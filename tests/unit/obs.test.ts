import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import http from 'node:http';
import type {AddressInfo} from 'node:net';
import type {Duplex} from 'node:stream';
import test from 'node:test';
import {Obs} from '../../skills/video-maker/assets/template/tools/screen/obs';

const sha = (text: string, kind = 'sha256') => createHash(kind).update(text).digest('base64');

function send(socket: Duplex, message: unknown): void {
  const data = Buffer.from(JSON.stringify(message));
  socket.write(Buffer.concat([data.length < 126 ? Buffer.from([0x81, data.length]) : Buffer.from([0x81, 126, data.length >> 8, data.length & 255]), data]));
}

/** Text frames sent by the client (always masked). */
function* messages(buffer: Buffer): Generator<any> {
  for (let i = 0; i + 6 <= buffer.length; ) {
    let length = buffer[i + 1] & 127;
    let head = i + 2;
    if (length === 126) {
      length = buffer.readUInt16BE(head);
      head += 2;
    }
    const mask = buffer.subarray(head, head + 4);
    const data = buffer.subarray(head + 4, head + 4 + length).map((b, k) => b ^ mask[k % 4]);
    if ((buffer[i] & 15) === 1) yield JSON.parse(data.toString());
    i = head + 4 + length;
  }
}

/** The part of obs-websocket 5 that the recorder uses. */
async function fakeObs(password: string): Promise<{url: string; close: () => void}> {
  const server = http.createServer();
  const sockets = new Set<Duplex>();
  server.on('upgrade', (request, socket) => {
    sockets.add(socket);
    const accept = sha(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`, 'sha1');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: obswebsocket.json\r\n\r\n`);
    send(socket, {op: 0, d: {rpcVersion: 1, authentication: {challenge: 'c', salt: 's'}}});
    socket.on('error', () => {});
    socket.on('data', (buffer: Buffer) => {
      for (const {op, d} of messages(buffer)) {
        if (op === 1 && d.authentication === sha(sha(`${password}s`) + 'c')) send(socket, {op: 2, d: {}});
        else if (op === 1) socket.end(Buffer.from([0x88, 2, 4009 >> 8, 4009 & 255]));
        else {
          const known = d.requestType === 'StopRecord';
          send(socket, {op: 7, d: {requestId: d.requestId, requestStatus: known ? {result: true, code: 100} : {result: false, code: 204, comment: 'unknown request'}, responseData: known ? {outputPath: '/tmp/a.mkv'} : undefined}});
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => {
    server.close();
    for (const socket of sockets) socket.destroy();
  }};
}

test('drives OBS with the right password and explains the wrong one', {skip: typeof WebSocket === 'undefined' && 'needs Node 22'}, async () => {
  const server = await fakeObs('secret');
  const obs = await Obs.connect('secret', server.url);
  assert.deepEqual(await obs.request('StopRecord'), {outputPath: '/tmp/a.mkv'});
  await assert.rejects(obs.request('Dance'), /unknown request/);
  obs.close();
  await assert.rejects(Obs.connect('wrong', server.url), /password/);
  server.close();
  await assert.rejects(Obs.connect('secret', 'ws://127.0.0.1:9'), /did not answer/);
});

test('a lost connection is an error, not a silence', {skip: typeof WebSocket === 'undefined' && 'needs Node 22'}, async () => {
  const {url, close} = await fakeObs('secret');
  const obs = await Obs.connect('secret', url);
  close();
  while (obs.connected) await new Promise((resolve) => setTimeout(resolve, 20));
  await assert.rejects(obs.request('StopRecord'), /closed/);
});
