/**
 * Runs scripts/replace-keys.mjs in a throwaway folder, with stand-ins for the AWS and Java commands.
 */
import { spawn, execFileSync } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';

const repo = path.resolve(__dirname, '../..');
const OLD_KEY = 'the-old-key';
let root: string;
let server: http.Server;
let letIn: () => string;

const file = (...names: string[]) => path.join(root, ...names);
const settings = () => Object.fromEntries(
  fs.readFileSync(file('android/secrets.properties'), 'utf8').split('\n').filter((line) => /^\w+=/.test(line))
    .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
);
const cloud = () => JSON.parse(fs.readFileSync(file('cloud.json'), 'utf8'));
const calls = () => (fs.existsSync(file('calls.log')) ? fs.readFileSync(file('calls.log'), 'utf8') : '');

function command(name: string, body: string) {
  fs.writeFileSync(file('bin', name), `#!${process.execPath}
const fs = require('fs'); const args = process.argv.slice(2); const root = ${JSON.stringify(root)};
fs.appendFileSync(root + '/calls.log', ${JSON.stringify(name)} + ' ' + args.join(' ') + '\\n');
${body}`, { mode: 0o755 });
}

function replaceKeys(args: string[], input = ''): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [file('scripts/replace-keys.mjs'), ...args], {
      env: { ...process.env, PATH: `${file('bin')}:${process.env.PATH}`, JAVA_HOME: '' },
    });
    let output = '';
    child.stdout.on('data', (part) => { output += part; });
    child.stderr.on('data', (part) => { output += part; });
    child.on('close', (code) => resolve({ code, output }));
    child.stdin.end(input);
  });
}

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'macher-keys-'));
  for (const name of ['scripts', 'android', 'bin']) fs.mkdirSync(file(name));
  for (const name of ['scripts/replace-keys.mjs', 'android/secrets.properties.example', '.gitignore']) {
    fs.copyFileSync(path.join(repo, name), file(name));
  }
  execFileSync('git', ['init', '-q'], { cwd: root });

  // The backend lets in whichever key letIn() names
  letIn = () => cloud().websocketApiKey;
  server = http.createServer((_request, response) => response.writeHead(500).end());
  server.on('upgrade', (request, socket) => {
    const key = new URL(request.url!, 'http://localhost').searchParams.get('apiKey');
    socket.end(key === letIn()
      ? 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'
      : 'HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/dev`;

  fs.writeFileSync(file('cloud.json'), JSON.stringify({ websocketApiKey: OLD_KEY, mlServiceApiKey: 'keep-me' }));
  command('aws', `
const cloud = root + '/cloud.json';
if (args[0] === 'sts') console.log('000000001234');
else if (args[0] === 'lambda') console.log('live/api-keys');
else if (args[0] === 'cloudformation') console.log(${JSON.stringify(url)});
else if (args[1] === 'get-secret-value') process.stdout.write(fs.readFileSync(cloud, 'utf8'));
else if (args[1] === 'put-secret-value') fs.copyFileSync(args[args.indexOf('--secret-string') + 1].replace('file://', ''), cloud);
else process.exit(2);`);
  command('keytool', `
if (args[0] === '-genkeypair') fs.writeFileSync(args[args.indexOf('-keystore') + 1], 'keystore for ' + process.env.MACHER_STORE_PASSWORD);
if (args[0] === '-list') console.log('SHA256: AA:BB');`);
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(root, { recursive: true, force: true });
});

test('a new backend key goes to AWS and the app settings, and is never shown', async () => {
  const { code, output } = await replaceKeys(['backend'], 'replace\n');
  expect(output).toContain('refuses the old one. Now build the app again');
  expect(code).toBe(0);

  const key = cloud().websocketApiKey;
  expect(key).toMatch(/^[0-9a-f]{64}$/);
  expect(cloud().mlServiceApiKey).toBe('keep-me');
  expect(settings()).toMatchObject({ WEBSOCKET_API_KEY: key, WEBSOCKET_URL: expect.stringMatching(/^ws:/) });
  for (const secret of [key, OLD_KEY]) expect(output + calls()).not.toContain(secret);
  expect(calls()).toContain('--secret-id live/api-keys');
  expect(fs.statSync(file('android/secrets.properties')).mode & 0o777).toBe(0o600);
});

test('the live backend stays as it is until the person types replace', async () => {
  const { code, output } = await replaceKeys(['backend'], 'yes\n');
  expect(code).toBe(1);
  expect(output).toContain('Nothing was changed');
  expect(cloud().websocketApiKey).toBe(OLD_KEY);
  expect(fs.existsSync(file('android/secrets.properties'))).toBe(false);
});

test('a refused AWS call stops before anything changes', async () => {
  command('aws', "if (args[0] === 'sts') console.log('000000001234'); else { console.error('AccessDenied'); process.exit(1); }");
  const { code, output } = await replaceKeys(['backend', '--yes']);
  expect(code).toBe(1);
  expect(output).toContain('AccessDenied');
  expect(cloud().websocketApiKey).toBe(OLD_KEY);
});

test('a new signing key is made next to the old one, and its password is never shown', async () => {
  fs.writeFileSync(file('android/secrets.properties'), 'WEBSOCKET_URL=wss://mine\nWEBSOCKET_API_KEY=mine\nRELEASE_STORE_FILE=old.keystore\n');
  expect((await replaceKeys(['signing'])).code).toBe(0);
  const first = settings();
  const { output } = await replaceKeys(['signing']);
  const second = settings();

  expect(second).toMatchObject({ WEBSOCKET_URL: 'wss://mine', WEBSOCKET_API_KEY: 'mine', RELEASE_KEY_ALIAS: 'macher' });
  expect(second.RELEASE_STORE_FILE).not.toBe(first.RELEASE_STORE_FILE);
  for (const { RELEASE_STORE_FILE, RELEASE_STORE_PASSWORD, RELEASE_KEY_PASSWORD } of [first, second]) {
    expect(RELEASE_KEY_PASSWORD).toBe(RELEASE_STORE_PASSWORD);
    expect(fs.readFileSync(file('android', RELEASE_STORE_FILE), 'utf8')).toBe(`keystore for ${RELEASE_STORE_PASSWORD}`);
    expect(output + calls()).not.toContain(RELEASE_STORE_PASSWORD);
  }
  expect(output).toContain('AA:BB');
});

test('nothing is written when git would pick the files up', async () => {
  fs.writeFileSync(file('.gitignore'), '');
  const { code, output } = await replaceKeys(['signing']);
  expect(code).toBe(1);
  expect(output).toContain('not ignored by git');
  expect(fs.readdirSync(file('android'))).toEqual(['secrets.properties.example']);
});

test('it asks which key when none is named', async () => {
  expect((await replaceKeys([])).output).toContain('Say which key');
});
