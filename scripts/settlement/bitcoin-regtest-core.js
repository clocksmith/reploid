/** Bitcoin Core integration for the isolated regtest pilot. RPC never connects to an existing wallet. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const loopback = '127.0.0.1';
async function unusedPort() {
  const server = createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, loopback, resolve));
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

export async function withRegtest(work) {
  const port = await unusedPort();
  const dir = await mkdtemp(join(tmpdir(), 'reploid-bitcoin-regtest-'));
  const binary = process.env.BITCOIN_BIN ? join(process.env.BITCOIN_BIN, 'bitcoind') : 'bitcoind';
  const daemon = spawn(binary, ['-regtest', '-datadir=' + dir, '-rpcport=' + port,
    '-rpcbind=' + loopback, '-rpcallowip=' + loopback, '-listen=0', '-networkactive=0', '-dnsseed=0',
    '-fixedseeds=0', '-connect=0', '-listenonion=0', '-printtoconsole=0', '-txindex=1'], { stdio: 'ignore' });
  let stopped = false;
  let startupError;
  const exit = new Promise(resolve => {
    daemon.once('error', error => { startupError = error; stopped = true; resolve(); });
    daemon.once('exit', () => { stopped = true; resolve(); });
  });
  let authorization;
  async function rpc(method, params = [], wallet) {
    const path = wallet ? '/wallet/' + encodeURIComponent(wallet) : '/';
    const response = await fetch('http://' + loopback + ':' + port + path, {
      method: 'POST', headers: { Authorization: authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 'reploid', method, params }),
      signal: AbortSignal.timeout(15000),
    });
    const result = await response.json();
    if (result.error) throw Error(method + ': ' + result.error.message);
    return result.result;
  }
  try {
    let chain;
    for (let i = 0; i < 100 && !stopped; i++) {
      try {
        const cookie = await readFile(join(dir, 'regtest', '.cookie'));
        authorization = 'Basic ' + cookie.toString('base64');
        chain = await rpc('getblockchaininfo');
        break;
      } catch { await delay(100); }
    }
    if (startupError) throw startupError;
    assert.equal(chain?.chain, 'regtest', 'isolated regtest failed to start');
    const { version, networkactive } = await rpc('getnetworkinfo');
    assert.ok(version >= 290000 && version < 300000, 'Bitcoin Core 29 required');
    assert.equal(networkactive, false);
    return await work(rpc, version);
  } finally {
    if (!stopped) daemon.kill('SIGTERM');
    const killed = setTimeout(() => { if (!stopped) daemon.kill('SIGKILL'); }, 5000);
    try { await exit; } finally { clearTimeout(killed); await rm(dir, { recursive: true, force: true }); }
  }
}

export const sats = btc => Math.round(btc * 100000000);
export const btc = amount => amount / 100000000;

export async function newKey(rpc, wallet) {
  const address = await rpc('getnewaddress', ['', 'bech32'], wallet);
  return rpc('getaddressinfo', [address], wallet);
}

// BIP174 maps for the one-input, one-output escrow transaction. Provide the signed funding output
// before publishing it and tell descriptor wallets where to find their own keys. Core signs and verifies.
function field(key, value) {
  assert.ok(key.length < 253 && value.length < 253);
  return Buffer.concat([Buffer.from([key.length]), key, Buffer.from([value.length]), value]);
}

function keyOrigin(key) {
  const path = key.hdkeypath.split('/').slice(1);
  const bytes = Buffer.alloc(4 * (1 + path.length));
  Buffer.from(key.hdmasterfingerprint, 'hex').copy(bytes);
  for (const [index, component] of path.entries()) {
    const hardened = /['h]$/.test(component);
    bytes.writeUInt32LE(Number(component.replace(/['h]$/, '')) + (hardened ? 0x80000000 : 0), 4 * (index + 1));
  }
  return field(Buffer.concat([Buffer.from([6]), Buffer.from(key.pubkey, 'hex')]), bytes);
}

export async function escrowPsbt(rpc, coins, outputs, locktime = 0) {
  const input = { txid: coins.txid, vout: coins.vout, sequence: 0xfffffffe };
  const raw = Buffer.from(await rpc('createrawtransaction', [[input], outputs, locktime]), 'hex');
  const script = Buffer.from(coins.scriptPubKey, 'hex');
  const value = Buffer.alloc(8);
  value.writeBigUInt64LE(BigInt(coins.amountSats));
  return Buffer.concat([
    Buffer.from('70736274ff', 'hex'), field(Buffer.from([0]), raw), Buffer.from([0]),
    field(Buffer.from([1]), Buffer.concat([value, Buffer.from([script.length]), script])),
    field(Buffer.from([5]), Buffer.from(coins.witnessScript, 'hex')), ...coins.keys.map(keyOrigin),
    Buffer.from([0, 0]),
  ]).toString('base64');
}

export async function addEscrowSignature(rpc, psbt, wallet, expectedCount) {
  const signed = await rpc('walletprocesspsbt', [psbt, true, 'ALL', false, false], wallet);
  const decoded = await rpc('decodepsbt', [signed.psbt]);
  assert.equal(Object.keys(decoded.inputs[0].partial_signatures ?? {}).length, expectedCount,
    'each wallet must contribute exactly one escrow signature');
  return signed.psbt;
}

export async function finalizeEscrow(rpc, psbt) {
  const final = await rpc('finalizepsbt', [psbt]);
  assert.ok(final.complete, 'a second escrow wallet signature is required');
  return final.hex;
}

export async function signEscrow(rpc, coins, outputs, signers, locktime = 0) {
  let psbt = await escrowPsbt(rpc, coins, outputs, locktime);
  for (const [index, wallet] of signers.entries()) {
    psbt = await addEscrowSignature(rpc, psbt, wallet, index + 1);
  }
  return finalizeEscrow(rpc, psbt);
}

// Prepare both transactions off-chain. Funding only becomes publishable after the dated refund is signed.
export async function prepareEscrowFunding(rpc, rail, amount, digest, keys) {
  assert.match(digest, /^[a-f0-9]{64}$/);
  const script = await rpc('createmultisig', [2, [rail.buyerKey, rail.providerKey, rail.arbiterKey], 'bech32']);
  assert.equal(script.address, rail.escrowAddress);
  const amountSats = amount + rail.spendFee;
  const template = await rpc('walletcreatefundedpsbt', [[], [
    { [script.address]: btc(amountSats) }, { data: digest },
  ], 0, { fee_rate: 2, replaceable: false, change_type: 'bech32' }], 'buyer');
  const signed = await rpc('walletprocesspsbt', [template.psbt], 'buyer');
  const finalized = await rpc('finalizepsbt', [signed.psbt]);
  assert.ok(finalized.complete);
  const transaction = await rpc('decoderawtransaction', [finalized.hex]);
  assert.equal((await rpc('decodepsbt', [template.psbt])).tx.txid, transaction.txid);
  for (const input of transaction.vin) {
    const prev = await rpc('gettxout', [input.txid, input.vout]);
    assert.equal(prev.scriptPubKey.type, 'witness_v0_keyhash');
    assert.ok(prev.confirmations > 0 && input.scriptSig.hex === '' && input.txinwitness.length === 2);
    assert.ok(input.sequence >= 0xfffffffe, 'wallet requested replaceable funding');
  }
  const outputs = transaction.vout.filter(output => output.scriptPubKey.address === script.address);
  assert.equal(outputs.length, 1);
  assert.equal(sats(outputs[0].value), amountSats);
  const coins = { txid: transaction.txid, vout: outputs[0].n, keys, amountSats,
    scriptPubKey: outputs[0].scriptPubKey.hex, witnessScript: script.redeemScript };
  const refund = await signEscrow(rpc, coins, [{ [rail.refundAddress]: btc(amount) }], ['buyer', 'provider'], rail.refundHeight);
  const decoded = await rpc('decoderawtransaction', [refund]);
  assert.equal(decoded.locktime, rail.refundHeight);
  assert.equal(decoded.vin.length, 1);
  assert.equal(decoded.vin[0].txid, coins.txid);
  assert.equal(decoded.vin[0].vout, coins.vout);
  assert.equal(decoded.vin[0].sequence, 0xfffffffe);
  assert.equal(decoded.vout.length, 1);
  assert.equal(decoded.vout[0].scriptPubKey.address, rail.refundAddress);
  assert.equal(sats(decoded.vout[0].value), amount);
  return { coins, hex: finalized.hex, refund, fundingFeeSats: sats(template.fee) };
}

export async function checkEscrowFunding(rpc, rail, amount, digest, coins) {
  const unspent = await rpc('gettxout', [coins.txid, coins.vout]);
  assert.ok(unspent?.confirmations >= 1, 'confirmed unspent funding is required');
  assert.equal(unspent.scriptPubKey.address, rail.escrowAddress);
  assert.equal(sats(unspent.value), amount + rail.spendFee);
  assert.ok(await rpc('getblockcount') < rail.refundHeight, 'refund already available');
  const transaction = await rpc('getrawtransaction', [coins.txid, true]);
  const commitment = transaction.vout.filter(out => out.scriptPubKey.type === 'nulldata');
  assert.equal(commitment.length, 1);
  assert.equal(commitment[0].scriptPubKey.hex, '6a20' + digest);
  assert.equal(sats(commitment[0].value), 0);
}
