import { rcp } from '@kit.RemoteCommunicationKit';
import { ErrorBody } from './Models';
import { LocalStore } from './LocalStore';
import { normalizeOrigin, safeApiPath, sessionCookie } from './Protocol';

export class ApiFailure extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
export class NativeApi {
  origin: string = '';
  userId: string = '';
  private cookie: string = '';
  private generation: number = 0;
  private sessionWrite: Promise<void> = Promise.resolve();
  private store: LocalStore;
  constructor(store: LocalStore) { this.store = store; }
  async configure(origin: string, allowLan: boolean): Promise<void> {
    this.origin = normalizeOrigin(origin, allowLan);
    this.cookie = '';
    this.userId = '';
    this.generation++;
    const generation = this.generation;
    await this.sessionWrite.catch(() => {});
    const secret = await this.store.secret();
    if (generation !== this.generation) throw new ApiFailure(409, 'Connection changed. Refresh before continuing.');
    if (secret?.origin === this.origin) this.cookie = secret.cookie;
  }
  async clear(): Promise<void> {
    this.generation++;
    this.cookie = '';
    this.userId = '';
    this.sessionWrite = this.sessionWrite.catch(() => {}).then(async () => { await this.store.clearSecret(); });
    await this.sessionWrite;
  }
  async request(path: string, method: rcp.HttpMethod = 'GET', content?: string | ArrayBuffer, fileName?: string): Promise<rcp.Response> {
    const requestGeneration = this.generation;
    const requestOrigin = this.origin;
    const headers: rcp.RequestHeaders = {
      'content-type': fileName ? 'application/octet-stream' : 'application/json',
      'X-TB-Request': '1', 'Origin': requestOrigin, 'Accept': 'application/json', 'Cache-Control': 'no-store'
    };
    if (this.cookie) headers['Cookie'] = this.cookie;
    if (this.userId) headers['X-TB-User'] = this.userId;
    if (fileName) headers['X-File-Name'] = encodeURIComponent(fileName);
    let session: rcp.Session | undefined = undefined;
    try {
      session = rcp.createSession();
      const response = await session.fetch(new rcp.Request(requestOrigin + safeApiPath(path), method, headers, content, undefined, undefined, {
        transfer: { autoRedirect: false, timeout: { connectMs: 10000, transferMs: 20000 } }
      }));
      if (requestGeneration !== this.generation) throw new ApiFailure(409, 'Connection changed. Refresh before continuing.');
      if (response.statusCode >= 300 && response.statusCode < 400) throw new ApiFailure(response.statusCode, 'Use the final HTTPS server address. Redirects are disabled.');
      if (response.statusCode < 200 || response.statusCode >= 300) {
        const body = response.toJSON() as ErrorBody | null;
        if (response.statusCode === 401 && this.cookie) await this.clear();
        throw new ApiFailure(response.statusCode, body?.error || 'Request failed (' + response.statusCode.toString() + ')');
      }
      const cookieHeader = response.headers['set-cookie'] || response.headers['Set-Cookie'];
      const cookie = sessionCookie(typeof cookieHeader === 'string' ? [cookieHeader] : cookieHeader || []);
      if (cookie !== undefined) {
        this.sessionWrite = this.sessionWrite.catch(() => {}).then(async () => {
          if (requestGeneration !== this.generation) throw new ApiFailure(409, 'Connection changed. Refresh before continuing.');
          if (cookie) await this.store.saveSecret({ origin: requestOrigin, cookie });
          else await this.store.clearSecret();
          if (requestGeneration !== this.generation) throw new ApiFailure(409, 'Connection changed. Refresh before continuing.');
          this.cookie = cookie;
        });
        await this.sessionWrite;
      }
      return response;
    } catch (error) {
      if (error instanceof ApiFailure) throw error;
      if (requestGeneration !== this.generation) throw new ApiFailure(409, 'Connection changed. Refresh before continuing.');
      throw error as Error;
    } finally {
      session?.close();
    }
  }
  async json<T>(path: string, method: rcp.HttpMethod = 'GET', body?: Object): Promise<T> {
    const response = await this.request(path, method, body === undefined ? undefined : JSON.stringify(body));
    return response.toJSON() as T;
  }
  async binary(path: string): Promise<ArrayBuffer> {
    const response = await this.request(path);
    if (!response.body) throw new Error('Empty response');
    return response.body;
  }
}
