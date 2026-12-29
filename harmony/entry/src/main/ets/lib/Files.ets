import { picker, fileIo as fs } from '@kit.CoreFileKit';
import { common } from '@kit.AbilityKit';
import { NativeApi } from './Api';
import { Attachment, AvatarBody, Ok } from './Models';
import { util } from '@kit.ArkTS';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';

async function readFile(uri: string, limit: number): Promise<ArrayBuffer> {
  try {
    const file = await fs.open(uri, fs.OpenMode.READ_ONLY);
    try {
      const size = (await fs.stat(file.fd)).size;
      if (size < 1 || size > limit) throw new Error('The file is empty or exceeds the size limit.');
      const buffer = new ArrayBuffer(size);
      let offset = 0;
      while (offset < size) {
        const chunk = new ArrayBuffer(size - offset);
        const read = await fs.read(file.fd, chunk);
        if (!read) throw new Error('The selected file changed while reading.');
        new Uint8Array(buffer).set(new Uint8Array(chunk, 0, read), offset);
        offset += read;
      }
      return buffer;
    } finally { await fs.close(file); }
  } catch (error) {
    throw new Error('无法读取文件。' + (error as Error).message);
  }
}
export async function saveTextFile(context:common.UIAbilityContext,name:string,text:string):Promise<void>{
  const dialog=new picker.DocumentViewPicker(context),uris=await dialog.save({newFileNames:[name]});if(!uris.length)return;
  const bytes = new util.TextEncoder().encodeInto(text);
  const content = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(content).set(bytes);
  writeDocument(uris[0], content);
}
function writeDocument(uri: string, data: ArrayBuffer): void {
  try {
    const file = fs.openSync(uri, fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
    try {
      let written = 0;
      while (written < data.byteLength) {
        const count = fs.writeSync(file.fd, written === 0 ? data : data.slice(written));
        if (count <= 0) throw new Error('File could not be saved.');
        written += count;
      }
      fs.fsyncSync(file.fd);
    } finally { fs.closeSync(file); }
  } catch (error) {
    throw new Error('无法保存文件。' + (error as Error).message);
  }
}
export async function uploadFile(context: common.UIAbilityContext, api: NativeApi, channel: string): Promise<Attachment | undefined> {
  const dialog = new picker.DocumentViewPicker(context);
  const uris = await dialog.select({ maxSelectNumber: 1 });
  if (!uris.length) return undefined;
  const name = decodeURIComponent(uris[0].split('/').pop() || 'file');
  const data = await readFile(uris[0], 10 * 1024 * 1024);
  const response = await api.request('/channels/' + channel + '/files', 'POST', data, name);
  return response.toJSON() as Attachment;
}
export async function changeAvatar(context: common.UIAbilityContext, api: NativeApi): Promise<void> {
  const dialog = new picker.DocumentViewPicker(context);
  const uris = await dialog.select({ maxSelectNumber: 1, fileSuffixFilters: ['Images|.png,.jpg,.jpeg,.webp'] });
  if (!uris.length) return;
  const data = await readFile(uris[0], 1048576);
  const body: AvatarBody = { base64: new util.Base64Helper().encodeToStringSync(new Uint8Array(data)) };
  await api.json<Ok>('/account/avatar', 'PUT', body);
}
export class AttachmentIntegrityError extends Error {
  constructor(message: string) { super(message); }
}

export async function readVerifiedAttachment(api: NativeApi, attachment: Attachment): Promise<ArrayBuffer> {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(attachment.id)) throw new Error('Invalid file identifier');
  const data = await api.binary('/files/' + attachment.id);
  if (data.byteLength !== attachment.size) throw new AttachmentIntegrityError('Incomplete file download. Try again.');
  if (canIUse('SystemCapability.Security.CryptoFramework.MessageDigest')) {
    try {
      const digest = cryptoFramework.createMd('SHA256');
      await digest.update({ data: new Uint8Array(data) });
      const result = await digest.digest();
      const actual = Array.from(result.data).map((value: number) => value.toString(16).padStart(2, '0')).join('');
      if (!attachment.sha256 || actual !== attachment.sha256.toLowerCase()) {
        throw new AttachmentIntegrityError('File checksum does not match. Download was not saved.');
      }
      return data;
    } catch (error) {
      if (error instanceof AttachmentIntegrityError) throw error;
      throw new AttachmentIntegrityError('文件校验失败，未保存文件。' + (error as Error).message);
    }
  }
  throw new AttachmentIntegrityError('此设备无法安全校验附件，未保存文件。');
}

export async function saveAttachment(context: common.UIAbilityContext, api: NativeApi, attachment: Attachment,
  current: () => boolean = () => true, onSaved: () => void = () => {}): Promise<void> {
  if (!current()) return;
  const dialog = new picker.DocumentViewPicker(context);
  const uris = await dialog.save({ newFileNames: [attachment.name] });
  if (!uris.length || !current()) return;
  const data = await readVerifiedAttachment(api, attachment);
  if (!current()) return;
  writeDocument(uris[0], data);
  if (current()) onSaved();
}
