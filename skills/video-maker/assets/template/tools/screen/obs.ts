/** Minimal client of OBS Studio's WebSocket server (protocol 5): start and stop the recording. */
import * as crypto from 'node:crypto';

const sha256 = (text: string) => crypto.createHash('sha256').update(text).digest('base64');

export class Obs {
  private waiting = new Map<string, {resolve: (data: any) => void; reject: (error: Error) => void}>();
  private constructor(private socket: WebSocket) {}

  static connect(password: string, url = 'ws://127.0.0.1:4455'): Promise<Obs> {
    if (typeof WebSocket === 'undefined') throw new Error('driving OBS needs Node 22 or later');
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url, 'obswebsocket.json');
      const obs = new Obs(socket);
      const lost = (message: string) => {
        reject(new Error(message));
        for (const {reject: fail} of obs.waiting.values()) fail(new Error(message));
        obs.waiting.clear();
      };
      socket.onerror = () => lost('OBS did not answer. Open it and turn on Tools > WebSocket Server Settings > Enable WebSocket server');
      socket.onclose = (e) => lost(e.code === 4009 ? 'OBS refused the password: put OBS_WEBSOCKET_PASSWORD in the .env file' : 'the connection with OBS was closed');
      socket.onmessage = ({data}) => {
        const {op, d} = JSON.parse(String(data));
        if (op === 0) {
          const auth = d.authentication && sha256(sha256(password + d.authentication.salt) + d.authentication.challenge);
          socket.send(JSON.stringify({op: 1, d: {rpcVersion: 1, eventSubscriptions: 0, ...(auth && {authentication: auth})}}));
        } else if (op === 2) resolve(obs);
        else if (op === 7) {
          const request = obs.waiting.get(d.requestId);
          obs.waiting.delete(d.requestId);
          if (d.requestStatus.result) request?.resolve(d.responseData ?? {});
          else request?.reject(new Error(`OBS: ${d.requestStatus.comment ?? `error ${d.requestStatus.code}`}`));
        }
      };
    });
  }

  get connected(): boolean {
    return this.socket.readyState === WebSocket.OPEN;
  }

  request(requestType: string): Promise<any> {
    if (!this.connected) return Promise.reject(new Error('the connection with OBS was closed'));
    const requestId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      this.waiting.set(requestId, {resolve, reject});
      this.socket.send(JSON.stringify({op: 6, d: {requestType, requestId}}));
    });
  }

  close(): void {
    this.socket.onclose = null;
    this.socket.close();
  }
}
