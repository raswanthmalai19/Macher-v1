// Make new keys without ever showing them. They go straight into AWS and
// android/secrets.properties, which git ignores.
//
//   node scripts/replace-keys.mjs signing           new key for signing release builds
//   node scripts/replace-keys.mjs backend [dev]     new key between the app and the backend
//
// Add --yes to skip the question before the live backend changes.
import { execFileSync } from 'child_process';
import { randomBytes } from 'crypto';
import fs from 'fs';
import http from 'http';
import https from 'https';
import os from 'os';
import path from 'path';
import readline from 'readline/promises';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const settingsFile = path.join(root, 'android', 'secrets.properties');
const args = process.argv.slice(2).filter((arg) => arg !== '--yes');
const sure = process.argv.includes('--yes');

class Stop extends Error {}

function run(command, commandArgs, env = {}) {
  try {
    return execFileSync(command, commandArgs, {
      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env },
    }).trim();
  } catch (error) {
    if (error.code === 'ENOENT') throw new Stop(`${command} is not installed.`);
    throw new Stop(`${command} ${commandArgs.slice(0, 2).join(' ')} failed: ${(error.stderr || error.message).trim()}`);
  }
}

function checkIgnored(file) {
  try {
    execFileSync('git', ['check-ignore', '-q', file], { cwd: root });
  } catch {
    throw new Stop(`${path.relative(root, file)} is not ignored by git, so nothing was written to it.`);
  }
}

function readSettings() {
  const file = fs.existsSync(settingsFile) ? settingsFile : `${settingsFile}.example`;
  return fs.readFileSync(file, 'utf8');
}

function setting(name) {
  return readSettings().match(new RegExp(`^${name}=(.*)$`, 'm'))?.[1].trim() ?? '';
}

function saveSettings(values) {
  let text = readSettings();
  for (const [name, value] of Object.entries(values)) {
    const line = new RegExp(`^${name}=.*$`, 'm');
    text = line.test(text) ? text.replace(line, () => `${name}=${value}`) : `${text.trimEnd()}\n${name}=${value}\n`;
  }
  fs.writeFileSync(settingsFile, text, { mode: 0o600 });
  fs.chmodSync(settingsFile, 0o600);
}

// Android Studio brings its own Java, which is often the only one on a Mac.
function findKeytool() {
  const places = [
    process.env.JAVA_HOME && path.join(process.env.JAVA_HOME, 'bin', 'keytool'),
    'keytool',
    '/Applications/Android Studio.app/Contents/jbr/Contents/Home/bin/keytool',
  ].filter(Boolean);
  for (const keytool of places) {
    try {
      execFileSync(keytool, ['-help'], { stdio: 'ignore' });
      return keytool;
    } catch {
      // try the next one
    }
  }
  throw new Stop('No Java found. Install Android Studio or a JDK first.');
}

function newSigningKey() {
  const day = new Date().toISOString().slice(0, 10);
  let name = `release-${day}.keystore`;
  for (let n = 2; fs.existsSync(path.join(root, 'android', name)); n++) name = `release-${day}-${n}.keystore`;
  const keystore = path.join(root, 'android', name);
  checkIgnored(settingsFile);
  checkIgnored(keystore);

  const keytool = findKeytool();
  const password = randomBytes(24).toString('hex');
  const env = { MACHER_STORE_PASSWORD: password };
  run(keytool, [
    '-genkeypair', '-keystore', keystore, '-storetype', 'PKCS12', '-alias', 'macher',
    '-keyalg', 'RSA', '-keysize', '4096', '-validity', '10000', '-dname', 'CN=MACHER',
    '-storepass:env', 'MACHER_STORE_PASSWORD', '-keypass:env', 'MACHER_STORE_PASSWORD',
  ], env);
  fs.chmodSync(keystore, 0o600);
  saveSettings({
    RELEASE_STORE_FILE: name, RELEASE_STORE_PASSWORD: password, RELEASE_KEY_ALIAS: 'macher', RELEASE_KEY_PASSWORD: password,
  });

  const details = run(keytool, ['-list', '-v', '-keystore', keystore, '-alias', 'macher', '-storepass:env', 'MACHER_STORE_PASSWORD'], env);
  console.log(`New signing key: android/${name}`);
  console.log(`Its public fingerprint: ${details.match(/SHA256: (\S+)/)?.[1] ?? 'not shown'}`);
  console.log('The password is saved in android/secrets.properties. Release builds use both from now on.');
  console.log('Back up those two files somewhere private. Without them you cannot update a published app.');
  console.log('A phone with an older release build has to uninstall it before it takes the new one.');
}

/** Knock on the backend the way the app does. 101 means let in, 401 or 403 means refused. */
function knock(url, key) {
  const target = new URL(url);
  const secure = target.protocol === 'wss:';
  target.protocol = secure ? 'https:' : 'http:';
  target.searchParams.set('apiKey', key);
  return new Promise((resolve) => {
    const request = (secure ? https : http).get(target, {
      timeout: 15000,
      headers: {
        Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
      },
    });
    request.on('upgrade', (response, socket) => { socket.destroy(); resolve(101); });
    request.on('response', (response) => { response.resume(); resolve(response.statusCode); });
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve(0));
  });
}

async function newBackendKey(environment) {
  checkIgnored(settingsFile);
  const region = ['--region', process.env.AWS_REGION || 'us-east-1'];
  const aws = (...commandArgs) => run('aws', [...commandArgs, ...region]);

  const account = aws('sts', 'get-caller-identity', '--query', 'Account', '--output', 'text');
  // Ask the live function which secret it reads, in case it is older than this code.
  const live = aws('lambda', 'get-function-configuration', '--function-name', `MACHER-ConnectHandler-${environment}`,
    '--query', 'Environment.Variables.API_KEYS_SECRET_NAME', '--output', 'text');
  const secretId = live === 'None' ? 'macher/api-keys' : live;
  let url = setting('WEBSOCKET_URL');
  if (!/^wss?:\/\//.test(url) || url.includes('YOUR_API_ID')) {
    url = aws('cloudformation', 'describe-stacks', '--stack-name', `VocalShield-${environment}`,
      '--query', "Stacks[0].Outputs[?OutputKey=='WebSocketApiEndpoint'].OutputValue", '--output', 'text');
  }
  if (!/^wss?:\/\//.test(url)) throw new Stop('Put your backend address in android/secrets.properties as WEBSOCKET_URL first.');

  const readKeys = () => JSON.parse(aws('secretsmanager', 'get-secret-value', '--secret-id', secretId, '--query', 'SecretString', '--output', 'text'));
  const keys = readKeys();
  const oldKey = keys.websocketApiKey;
  if (!oldKey) throw new Stop(`${secretId} holds no websocketApiKey, so nothing was changed.`);

  console.log(`This changes the live ${environment} backend, in the AWS account ending in ${account.slice(-4)}.`);
  console.log('Every copy of the app built with the old key loses the backend within a few minutes.');
  console.log('Until it is built again with the new key, it only uses the checks on the phone.');
  if (!sure) {
    const ask = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await ask.question('Type replace to go on: ');
    ask.close();
    if (answer.trim() !== 'replace') throw new Stop('Nothing was changed.');
  }

  const newKey = randomBytes(32).toString('hex');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'macher-'));
  try {
    const file = path.join(folder, 'keys.json');
    fs.writeFileSync(file, JSON.stringify({ ...keys, websocketApiKey: newKey }), { mode: 0o600 });
    aws('secretsmanager', 'put-secret-value', '--secret-id', secretId, '--secret-string', `file://${file}`, '--query', 'VersionId', '--output', 'text');
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
  if (readKeys().websocketApiKey !== newKey) throw new Stop('AWS did not keep the new key. Run this again.');
  saveSettings({ WEBSOCKET_URL: url, WEBSOCKET_API_KEY: newKey });
  console.log('The new key is in AWS and in android/secrets.properties.');

  // The connect function remembers a key for five minutes, so the old one can work a little longer.
  console.log('Waiting for the backend to take the new key and refuse the old one. This can take about six minutes.');
  const end = Date.now() + 8 * 60 * 1000;
  for (;;) {
    const [withNew, withOld] = [await knock(url, newKey), await knock(url, oldKey)];
    if (withNew === 101 && [401, 403].includes(withOld)) break;
    if (Date.now() > end) {
      throw new Stop(`The key is replaced, but the check did not pass: the new key gets ${withNew || 'no answer'}, the old one ${withOld || 'no answer'}.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20000));
  }
  console.log('Done. The backend lets the new key in and refuses the old one. Now build the app again and reinstall it.');
}

try {
  const [what, environment = 'dev'] = args;
  if (what === 'signing') newSigningKey();
  else if (what === 'backend') await newBackendKey(environment);
  else throw new Stop('Say which key: node scripts/replace-keys.mjs signing, or node scripts/replace-keys.mjs backend');
} catch (error) {
  if (!(error instanceof Stop)) throw error;
  console.error(error.message);
  process.exitCode = 1;
}
