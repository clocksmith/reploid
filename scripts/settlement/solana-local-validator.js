// Disposable loopback Agave validator with a fixed supply of valueless six-decimal tokens.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Connection, Keypair, PublicKey, SystemProgram } from '@solana/web3.js';
import {
  AccountLayout, AccountState, getAssociatedTokenAddressSync, MintLayout, TOKEN_PROGRAM_ID,
} from '@solana/spl-token';

async function writeGenesisAccount(directory, address, owner, lamports, data) {
  const account = { lamports, data: [data.toString('base64'), 'base64'], owner: owner.toBase58(),
    executable: false, rentEpoch: 0, space: data.length };
  await writeFile(join(directory, address.toBase58() + '.json'), JSON.stringify({ pubkey: address.toBase58(), account }));
}

async function seedGenesis(directory, mint, a, c, supply) {
  const none = PublicKey.default;
  const mintData = Buffer.alloc(MintLayout.span);
  MintLayout.encode({ mintAuthorityOption: 0, mintAuthority: none, supply, decimals: 6, isInitialized: true,
    freezeAuthorityOption: 0, freezeAuthority: none }, mintData);
  const inventory = Buffer.alloc(AccountLayout.span);
  AccountLayout.encode({ mint, owner: a, amount: supply, delegateOption: 0, delegate: none, state: AccountState.Initialized,
    isNativeOption: 0, isNative: 0n, delegatedAmount: 0n, closeAuthorityOption: 0, closeAuthority: none }, inventory);
  await mkdir(directory);
  await writeGenesisAccount(directory, mint, TOKEN_PROGRAM_ID, 10_000_000, mintData);
  await writeGenesisAccount(directory, getAssociatedTokenAddressSync(mint, a), TOKEN_PROGRAM_ID, 10_000_000, inventory);
  await writeGenesisAccount(directory, a, SystemProgram.programId, 1_000_000_000, Buffer.alloc(0));
  await writeGenesisAccount(directory, c, SystemProgram.programId, 1_000_000_000, Buffer.alloc(0));
}

export async function withLocalValidator({ mint, a, c, supply }, run) {
  const binary = process.env.SOLANA_TEST_VALIDATOR || 'solana-test-validator';
  const version = execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim();
  const dir = await mkdtemp(join(tmpdir(), 'reploid-solana-'));
  const ledger = join(dir, 'ledger');
  let daemon;
  let exit;
  let stopped = false;
  try {
    const accounts = join(dir, 'accounts');
    await seedGenesis(accounts, mint, a, c, supply);
    const port = randomInt(20000, 48000);
    daemon = spawn(binary, ['--quiet', '--ledger', ledger, '--account-dir', accounts, '--mint', Keypair.generate().publicKey.toBase58(),
      '--bind-address', '127.0.0.1', '--rpc-port', String(port), '--faucet-port', String(port + 2), '--faucet-sol', '0',
      '--gossip-port', String(port + 3), '--dynamic-port-range', (port + 4) + '-' + (port + 100),
      '--ticks-per-slot', '16'], { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] });
    let diagnostic = '';
    daemon.stderr.on('data', bytes => { diagnostic = (diagnostic + bytes).slice(-4000); });
    exit = new Promise(resolve => {
      daemon.once('error', error => { stopped = true; diagnostic += error.message; resolve(); });
      daemon.once('exit', () => { stopped = true; resolve(); });
    });
    const url = 'http://127.0.0.1:' + port;
    const connection = new Connection(url, 'finalized');
    for (let i = 0; i < 160 && !stopped; i++) {
      const account = await connection.getAccountInfo(getAssociatedTokenAddressSync(mint, a)).catch(error => {
        diagnostic = String(error);
        return null;
      });
      if (account?.owner.equals(TOKEN_PROGRAM_ID) && AccountLayout.decode(account.data).amount === supply) {
        return await run({ dir, url, version, connection });
      }
      await delay(250);
    }
    const log = await readFile(join(ledger, 'validator.log'), 'utf8').catch(() => '');
    assert.fail('Local validator did not start: ' + diagnostic + '\n' + log.slice(-1200));
  } finally {
    if (daemon && !stopped) daemon.kill('SIGTERM');
    const timer = setTimeout(() => { if (daemon && !stopped) daemon.kill('SIGKILL'); }, 4000);
    try { await exit; } finally { clearTimeout(timer); await rm(dir, { recursive: true, force: true }); }
  }
}
