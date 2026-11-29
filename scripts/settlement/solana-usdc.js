// Each invocation runs on the participant's own machine. Transaction files are standard
// Solana legacy wire bytes in base64 and carry partial signatures between wallets.
import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Connection, Keypair, Transaction } from '@solana/web3.js';
import { ACCOUNT_SIZE } from '@solana/spl-token';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import { assertUsdcNetwork, assertUsdcTransaction, buildUsdcTransaction, createUsdcQuote, verifyUsdcPayment, verifyUsdcQuote } from '@reploid/payments';
import { rememberPaymentAuthorization } from './solana-authorization.js';

const usages = {
  quote: '--network NAME --payer ADDRESS --keypair PAYEE_FILE --usd AMOUNT --expires-at UNIX_SECONDS --rpc URL --out FILE [--job-id HEX]',
  prepare: '--quote FILE --fee-payer ADDRESS --rpc URL --out FILE',
  inspect: '--quote FILE --fee-payer ADDRESS --transaction FILE --rpc URL',
  sign: '--quote FILE --fee-payer ADDRESS --transaction FILE --role payer|fee-payer --keypair FILE --rpc URL --out FILE [--payee ADDRESS] [--usd AMOUNT] [--max-fee-lamports N] [--state-dir DIR]',
  combine: '--quote FILE --fee-payer ADDRESS --transaction FILE --cosigned FILE --out FILE',
  submit: '--quote FILE --fee-payer ADDRESS --transaction FILE --rpc URL',
  verify: '--quote FILE --signature SIGNATURE --rpc URL [--fee-payer ADDRESS]',
};

const help = () => Object.entries(usages).map(([command, usage]) => command + ' ' + usage).join('\n');
const encode = (transaction, complete = false) =>
  transaction.serialize({ requireAllSignatures: complete, verifySignatures: true });

function options(command, argv) {
  if (!Object.hasOwn(usages, command)) throw new Error('Unknown payment command. See --help.');
  const spec = usages[command];
  const keys = [...spec.matchAll(/--([a-z-]+)/g)].map(match => match[1]);
  const { values, tokens } = parseArgs({ args: argv, strict: true, tokens: true,
    options: Object.fromEntries(keys.map(key => [key, { type: 'string' }])) });
  if (new Set(tokens.map(t => t.name)).size !== tokens.length) throw new Error('Duplicate command option');
  for (const key of keys) {
    if (!spec.includes('[--' + key + ' ') && !values[key]) throw new Error('Missing --' + key);
  }
  return values;
}

const decimalInteger = text => /^\d+$/.test(text) && Number.isSafeInteger(Number(text));
const acceptedQuote = file => readFile(file, 'utf8').then(JSON.parse);
const write = (file, value) => writeFile(file, value + '\n', { encoding: 'utf8', flag: 'wx', mode: 0o600 });

async function readWallet(file) {
  let bytes;
  try { bytes = JSON.parse(await readFile(file, 'utf8')); }
  catch { throw new Error('Cannot read Solana keypair file'); }
  if (!Array.isArray(bytes) || bytes.length !== 64 || !bytes.every(b => Number.isInteger(b) && b >= 0 && b <= 255)) {
    throw new Error('Expected a 64-byte Solana keypair file');
  }
  return Keypair.fromSecretKey(Uint8Array.from(bytes));
}

async function readTransaction(file) {
  const text = (await readFile(file, 'utf8')).trim();
  const wire = Buffer.from(text, 'base64');
  if (!wire.length || wire.length > 1232 || wire.toString('base64') !== text) throw new Error('Invalid transaction wire encoding');
  const transaction = Transaction.from(wire);
  if (!encode(transaction).equals(wire)) throw new Error('Noncanonical transaction encoding');
  return transaction;
}

async function checkLiveBlockhash(connection, transaction) {
  const valid = await connection.isBlockhashValid(transaction.recentBlockhash, { commitment: 'confirmed' });
  if (!valid.value) throw new Error('Recent blockhash has expired or is unknown to this RPC');
}

async function feeEstimate(connection, transaction) {
  const [fee, accountRent] = await Promise.all([
    connection.getFeeForMessage(transaction.compileMessage(), 'confirmed'),
    connection.getMinimumBalanceForRentExemption(ACCOUNT_SIZE, 'confirmed'),
  ]);
  if (!Number.isSafeInteger(fee.value) || fee.value < 0 || !Number.isSafeInteger(accountRent) || accountRent < 0) {
    throw new Error('RPC could not quote the fee and token-account rent');
  }
  // The recipient account could close between signing and execution. Budget its full rent.
  return { transactionFeeLamports: fee.value, maxAccountRentLamports: accountRent,
    estimatedMaxLamports: fee.value + accountRent };
}

function openRpc(url) {
  const endpoint = new URL(url);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname);
  if (endpoint.protocol !== 'https:' && !(local && endpoint.protocol === 'http:')) {
    throw new Error('Use HTTPS or a loopback HTTP RPC');
  }
  return new Connection(url, 'confirmed');
}

async function issueQuote(args, connection) {
  if (!decimalInteger(args['expires-at'])) throw new Error('Expiry must be Unix seconds');
  const wallet = await readWallet(args.keypair);
  const envelope = await createUsdcQuote({ jobId: args['job-id'] ?? randomBytes(16).toString('hex'),
    network: args.network, genesisHash: await connection.getGenesisHash(), payer: args.payer,
    payee: wallet.publicKey.toBase58(), usd: args.usd, expiresAt: Number(args['expires-at']) },
  bytes => nacl.sign.detached(bytes, wallet.secretKey));
  const quote = await verifyUsdcQuote(envelope);
  await assertUsdcNetwork({ connection, quote });
  await write(args.out, JSON.stringify(envelope, null, 2));
  return quote;
}

async function sign({ args, connection, quote, transaction, feePayer }) {
  if (!['payer', 'fee-payer'].includes(args.role)) throw new Error('Unknown signing role');
  const expectedSigner = args.role === 'payer' ? quote.payer : feePayer;
  if (expectedSigner === quote.payer && (args.payee !== quote.payee || args.usd !== quote.usd)) {
    throw new Error('Payer must supply the agreed --payee and --usd (exactly two decimal places)');
  }
  const wallet = await readWallet(args.keypair);
  const signer = wallet.publicKey.toBase58();
  if (signer !== expectedSigner) {
    throw new Error('Keypair does not match the requested signing role');
  }
  await checkLiveBlockhash(connection, transaction);
  let fee;
  if (signer === feePayer) {
    const limit = args['max-fee-lamports'];
    if (!decimalInteger(limit)) throw new Error('Fee payer must provide --max-fee-lamports for fees and possible token-account rent');
    fee = await feeEstimate(connection, transaction);
    if (fee.estimatedMaxLamports > Number(limit)) throw new Error('Fee and possible account rent exceed the fee payer limit');
  }
  if (signer === quote.payer) {
    await rememberPaymentAuthorization({ quote, messageBytes: transaction.serializeMessage(), directory: args['state-dir'] });
  }
  transaction.partialSign(wallet);
  await write(args.out, encode(transaction).toString('base64'));
  return { reference: quote.reference, signedBy: signer, fee };
}

async function submit({ args, connection, quote, transaction }) {
  const wire = encode(transaction, true);
  const signature = bs58.encode(transaction.signature);
  const statuses = await connection.getSignatureStatuses([signature], { searchTransactionHistory: true });
  if (statuses.value[0]) {
    if (statuses.value[0].err) throw new Error('This transaction failed on chain: ' + signature);
    return { reference: quote.reference, signature, status: statuses.value[0].confirmationStatus ?? 'observed' };
  }
  if (quote.expiresAt <= Math.floor(Date.now() / 1000)) throw new Error('Payment quote has expired');
  await checkLiveBlockhash(connection, transaction);
  try {
    const submitted = await connection.sendRawTransaction(wire, { skipPreflight: false, preflightCommitment: 'confirmed' });
    if (submitted !== signature) throw new Error('RPC returned a different signature');
  } catch (error) {
    throw new Error('Submission unconfirmed. Check ' + signature + ' or retry the same transaction file ' + args.transaction +
      '. RPC: ' + error.message);
  }
  return { reference: quote.reference, signature, status: 'submitted' };
}

export async function runUsdcCli(argv, connect = openRpc) {
  if (!argv.length || argv.includes('--help') || argv.includes('-h')) return help();
  const [command, ...rest] = argv;
  const args = options(command, rest);
  const connection = args.rpc ? connect(args.rpc) : undefined;
  if (command === 'quote') return issueQuote(args, connection);
  const historical = command === 'verify' || command === 'submit';
  const quote = await verifyUsdcQuote(await acceptedQuote(args.quote), historical ? { now: null } : {});
  const feePayer = args['fee-payer'];
  if (command === 'verify') return verifyUsdcPayment({ connection, quote, signature: args.signature, feePayer });
  if (command === 'prepare') {
    const tx = await buildUsdcTransaction({ connection, quote, feePayer });
    await write(args.out, encode(tx).toString('base64'));
    return { reference: quote.reference, feePayer, recentBlockhash: tx.recentBlockhash };
  }
  const transaction = await readTransaction(args.transaction);
  assertUsdcTransaction({ quote, transaction, feePayer });
  if (command === 'combine') {
    const other = await readTransaction(args.cosigned);
    if (!other.serializeMessage().equals(transaction.serializeMessage())) throw new Error('Partial signatures cover different messages');
    for (const { publicKey, signature } of other.signatures) {
      if (signature) transaction.addSignature(publicKey, signature);
    }
    await write(args.out, encode(transaction, true).toString('base64'));
    return { reference: quote.reference, signature: bs58.encode(transaction.signature) };
  }
  await assertUsdcNetwork({ connection, quote });
  const context = { args, connection, quote, transaction, feePayer };
  if (command === 'sign') return sign(context);
  if (command === 'submit') return submit(context);
  return { quote, feePayer, recentBlockhash: transaction.recentBlockhash,
    signedBy: transaction.signatures.filter(s => s.signature).map(s => s.publicKey.toBase58()),
    fees: await feeEstimate(connection, transaction) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runUsdcCli(process.argv.slice(2)).then(result => {
    console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
