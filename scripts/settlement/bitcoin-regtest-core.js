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

export async function signEscrow(rpc, coins, outputs, signers, locktime = 0) {
  const input = { txid: coins.txid, vout: coins.vout, sequence: 0xfffffffe };
  const raw = Buffer.from(await rpc('createrawtransaction', [[input], outputs, locktime]), 'hex');
  const script = Buffer.from(coins.scriptPubKey, 'hex');
  const value = Buffer.alloc(8);
  value.writeBigUInt64LE(BigInt(coins.amountSats));
  let psbt = Buffer.concat([
    Buffer.from('70736274ff', 'hex'), field(Buffer.from([0]), raw), Buffer.from([0]),
    field(Buffer.from([1]), Buffer.concat([value, Buffer.from([script.length]), script])),
    field(Buffer.from([5]), Buffer.from(coins.witnessScript, 'hex')), ...coins.keys.map(keyOrigin),
    Buffer.from([0, 0]),
  ]).toString('base64');
  for (const [index, wallet] of signers.entries()) {
    const signed = await rpc('walletprocesspsbt', [psbt, true, 'ALL', false, false], wallet);
    psbt = signed.psbt;
    const decoded = await rpc('decodepsbt', [psbt]);
    assert.equal(Object.keys(decoded.inputs[0].partial_signatures ?? {}).length, index + 1,
      'each wallet must contribute exactly one escrow signature');
  }
  const final = await rpc('finalizepsbt', [psbt]);
  assert.ok(final.complete, 'a second escrow wallet signature is required');
  return final.hex;
}
