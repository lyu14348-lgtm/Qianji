import { preferences } from '@kit.ArkData';
import { common } from '@kit.AbilityKit';
import { asset } from '@kit.AssetStoreKit';
import { util } from '@kit.ArkTS';
import { BusinessError } from '@kit.BasicServicesKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { NativeSettings, SessionSecret, CacheEnvelope } from './Models';

export class LocalStore {
  private prefs?: preferences.Preferences;
  private cacheTail: Promise<void> = Promise.resolve();
  private filesDir: string = '';
  private encoder: util.TextEncoder = new util.TextEncoder();
  private decoder: util.TextDecoder = util.TextDecoder.create('utf-8');
  async open(context: common.UIAbilityContext): Promise<void> {
    try {
      this.prefs = await preferences.getPreferences(context, { name: 'three_body_native' });
      this.filesDir = context.filesDir;
    } catch (error) {
      this.prefs = undefined;
      this.filesDir = '';
      throw error as Error;
    }
  }
  private requirePreferences(): preferences.Preferences {
    if (!this.prefs) throw new Error('本机存储尚未就绪，请重新打开千机。');
    return this.prefs;
  }
  async get(key: string, fallback: string = ''): Promise<string> {
    try {
      return (await this.requirePreferences().get(key, fallback)) as string || fallback;
    } catch (error) {
      throw new Error('无法读取本机设置。' + (error as Error).message);
    }
  }
  async put(key: string, value: string): Promise<void> {
    await this.writePreference(key, value);
  }
  async remove(key: string): Promise<void> {
    await this.writePreference(key);
  }
  private async writePreference(key: string, value?: string): Promise<void> {
    const prefs = this.requirePreferences();
    try {
      if (value === undefined) await prefs.delete(key);
      else await prefs.put(key, value);
      await prefs.flush();
    } catch (error) {
      throw new Error('无法保存本机设置。' + (error as Error).message);
    }
  }
  async settings(): Promise<NativeSettings> {
    const raw = await this.get('connection');
    if (raw) return JSON.parse(raw) as NativeSettings;
    const initial: NativeSettings = { origin: '', allowLan: false, installationId: util.generateRandomUUID(true) };
    await this.put('connection', JSON.stringify(initial));
    return initial;
  }
  private alias(): asset.AssetMap {
    const query: asset.AssetMap = new Map();
    query.set(asset.Tag.ALIAS, this.encoder.encodeInto('three_body_session_v1'));
    return query;
  }
  async secret(): Promise<SessionSecret | undefined> {
    const query = this.alias();
    query.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL);
    try {
      const rows = await asset.query(query);
      if (!rows.length) return undefined;
      return JSON.parse(this.decoder.decodeToString(rows[0].get(asset.Tag.SECRET) as Uint8Array)) as SessionSecret;
    } catch (error) {
      if ((error as BusinessError).code === 24000002) return undefined;
      throw error as Error;
    }
  }
  async saveSecret(value: SessionSecret): Promise<void> {
    const attrs = this.alias();
    attrs.set(asset.Tag.SECRET, this.encoder.encodeInto(JSON.stringify(value)));
    attrs.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_UNLOCKED);
    attrs.set(asset.Tag.SYNC_TYPE, asset.SyncType.NEVER);
    attrs.set(asset.Tag.CONFLICT_RESOLUTION, asset.ConflictResolution.OVERWRITE);
    try {
      await asset.add(attrs);
    } catch (error) {
      // Asset errors may contain implementation details. Never show a session value in the UI.
      const code = (error as BusinessError).code;
      if (!code) throw error as Error;
      throw new Error('无法安全保存登录信息，请解锁设备后重试。');
    }
  }
  async clearSecret(): Promise<void> {
    try { await asset.remove(this.alias()); } catch (error) {
      if ((error as BusinessError).code !== 24000002) throw error as Error;
    }
  }
  async cache(scope: string, key: string, value?: string): Promise<string> {
    if (!/^[a-z0-9-]{1,75}$/.test(key)) throw new Error('Invalid local cache key');
    if (!this.filesDir) throw new Error('本机存储尚未就绪，请重新打开千机。');
    const path = this.filesDir + '/tb-' + key + '.json';
    // Preserve call order even when a preference write is not awaited.
    const result = this.cacheTail.then(() => this.accessCache(path, scope, value));
    this.cacheTail = result.then((): void => {}, (): void => {});
    return result;
  }
  private async accessCache(path: string, scope: string, value?: string): Promise<string> {
    if (value === undefined) {
      try {
        if (!(await fs.access(path))) return '';
        const envelope = JSON.parse(await fs.readText(path)) as CacheEnvelope;
        return envelope.scope === scope ? envelope.value : '';
      } catch (error) {
        throw new Error('无法读取离线内容。' + (error as Error).message);
      }
    }
    const temp = path + '.' + util.generateRandomUUID(true) + '.tmp';
    const envelope: CacheEnvelope = { scope, value };
    try {
      const file = await fs.open(temp, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
      try {
        const payload = this.encoder.encodeInto(JSON.stringify(envelope)).buffer;
        if ((await fs.write(file.fd, payload)) !== payload.byteLength) throw new Error('离线内容写入不完整。');
        await fs.fsync(file.fd);
      } finally { await fs.close(file); }
      await fs.rename(temp, path);
      return value;
    } catch (error) {
      try { if (await fs.access(temp)) await fs.unlink(temp); } catch { /* Keep the original write error. */ }
      throw error as Error;
    }
  }
}
