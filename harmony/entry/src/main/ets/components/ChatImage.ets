import { image } from '@kit.ImageKit';
import { ApiFailure, NativeApi } from '../lib/Api';
import { AttachmentIntegrityError, readVerifiedAttachment, saveAttachment } from '../lib/Files';
import { LocalStore } from '../lib/LocalStore';
import { Attachment } from '../lib/Models';
import { fitImageView, isChatImage, isRasterPayload, PreviewSize, PreviewTransform, previewSize } from '../lib/ChatImagePolicy';
import { common } from '@kit.AbilityKit';

// Only one transfer/decode per size class. A tapped picture need not wait on queued thumbnails.
let thumbnails: Promise<void> = Promise.resolve();
let originals: Promise<void> = Promise.resolve();

@Component
export struct ChatImage {
  api: NativeApi = new NativeApi(new LocalStore());
  file: Attachment = { id: '', name: '', size: 0, sha256: '' };
  full: boolean = false;
  language: string = 'zh-CN';
  foreground: string = '#17253B';
  muted: string = '#52647C';
  surface: string = '#FFFFFF';
  link: string = '#155BBD';
  current: () => boolean = () => false;
  toggle: () => void = () => {};
  onUnauthorized: (e: Error) => void = (_e: Error) => {};

  @State private pixels: image.PixelMap | undefined = undefined;
  @State private failed: boolean = false;
  @State private failureText: string = '';
  @State private saving: boolean = false;
  @State private saveFailed: boolean = false;
  @State private saved: boolean = false;
  @State private view: PreviewTransform = { scale: 1, x: 0, y: 0 };
  private original: PreviewSize = { width: 0, height: 0 };
  private viewport: PreviewSize = { width: 0, height: 0 };
  private startScale: number = 1;
  private startX: number = 0;
  private startY: number = 0;
  private revision: number = 0;
  private visible: boolean = false;
  private mounted: boolean = false;
  private origin: string = '';
  private user: string = '';

  private label(zh: string, en: string): string { return this.language === 'en' ? en : zh; }
  private valid(): boolean {
    return this.mounted && this.origin === this.api.origin && this.user === this.api.userId && this.current();
  }
  private wanted(ticket: number): boolean { return this.visible && this.revision === ticket && this.valid(); }
  private release(): void {
    this.revision++;
    const old = this.pixels;
    this.pixels = undefined;
    if (old) old.release().catch(() => {});
  }
  private setInViewport(show: boolean): void {
    if (show === this.visible || !this.mounted) return;
    this.visible = show;
    if (!show) this.release();
    else if (!this.failed) this.load();
  }
  aboutToAppear(): void {
    this.origin = this.api.origin;
    this.user = this.api.userId;
    this.mounted = true;
    if (this.full) this.setInViewport(true);
  }
  aboutToDisappear(): void {
    this.mounted = false;
    this.visible = false;
    this.release();
  }
  private load(): void {
    this.failed = false;
    this.failureText = '';
    this.view = { scale: 1, x: 0, y: 0 };
    const ticket = ++this.revision;
    if (this.full) originals = originals.then(() => this.fetchPixels(ticket)).catch(() => {});
    else thumbnails = thumbnails.then(() => this.fetchPixels(ticket)).catch(() => {});
  }
  private async fetchPixels(ticket: number): Promise<void> {
    if (!this.wanted(ticket)) return;
    let message = this.label('图片加载失败，请检查网络', 'Could not load the image. Check your connection.');
    try {
      if (!isChatImage(this.file)) throw new Error('Not an image attachment');
      const data = await readVerifiedAttachment(this.api, this.file);
      if (!this.wanted(ticket)) return;
      message = this.label('这张图片暂时无法预览', 'Preview unavailable for this image');
      if (!isRasterPayload(data)) throw new Error('Unsupported image type');
      const source = image.createImageSource(data);
      try {
        const info = await source.getImageInfo(0);
        if (!this.wanted(ticket)) return;
        const target = previewSize(info.size.width, info.size.height, this.full);
        if (!target) {
          message = this.label('图片尺寸过大，无法预览', 'Image too large to preview');
          throw new Error('Image dimensions exceed preview limit');
        }
        const pixels = await source.createPixelMap({ index: 0, desiredSize: target, editable: false });
        if (this.wanted(ticket)) {
          this.original = target;
          this.pixels = pixels;
        }
        else pixels.release().catch(() => {});
      } finally {
        source.release().catch(() => {});
      }
    } catch (error) {
      if (this.wanted(ticket)) {
        const status = (error as ApiFailure).status;
        if (error instanceof AttachmentIntegrityError) message = this.label('图片不完整，请重新加载', 'Image incomplete. Please reload.');
        else if (status === 403 || status === 404 || status === 410) message = this.label('图片已移除或无权查看', 'Image removed or no longer accessible');
        this.failureText = message;
        this.failed = true;
      }
      if ((error as ApiFailure).status === 401) this.onUnauthorized(error as Error);
    }
  }
  private async save(): Promise<void> {
    if (this.saving || !this.valid()) return;
    this.saving = true;
    this.saveFailed = false;
    this.saved = false;
    try {
      await saveAttachment(this.getUIContext().getHostContext() as common.UIAbilityContext, this.api, this.file,
        () => this.valid(), () => { this.saved = true; });
    } catch (error) {
      if (this.valid()) this.saveFailed = true;
      if ((error as ApiFailure).status === 401) this.onUnauthorized(error as Error);
    } finally {
      if (this.mounted) this.saving = false;
    }
  }
  private toggleZoom(): void {
    if (!this.pixels || !this.valid()) return;
    this.view = fitImageView(this.original, this.viewport, this.view.scale > 1 ? 1 : 2.5, 0, 0);
  }
  private zoomLabel(): string {
    return this.view.scale > 1 ? this.label('还原', 'Fit') : this.label('放大', 'Zoom in');
  }
  private renderFailed(): void {
    if (this.mounted && this.visible && this.pixels) {
      this.failureText = this.label('图片未能显示', 'Could not display the image');
      this.failed = true;
      this.release();
    }
  }
  @Builder private enlarged() {
    Stack() {
      Image(this.pixels).width('100%').height('100%').objectFit(ImageFit.Contain)
        .scale({ x: this.view.scale, y: this.view.scale })
        .translate({ x: this.view.x, y: this.view.y })
        .accessibilityText(this.file.name).onError(() => { this.renderFailed(); })
    }.width('100%').height('100%').clip(true)
      .onAreaChange((_old: Area, area: Area) => {
        this.viewport = { width: Number(area.width), height: Number(area.height) };
        this.view = fitImageView(this.original, this.viewport, this.view.scale, this.view.x, this.view.y);
      })
      .gesture(GestureGroup(GestureMode.Exclusive,
        PinchGesture().onActionStart(() => { this.startScale = this.view.scale; })
          .onActionUpdate((event: GestureEvent) => {
            this.view = fitImageView(this.original, this.viewport, this.startScale * event.scale, this.view.x, this.view.y);
          }),
        PanGesture({ direction: PanDirection.All, distance: 8 })
          .onActionStart(() => { this.startX = this.view.x; this.startY = this.view.y; })
          .onActionUpdate((event: GestureEvent) => {
            if (this.view.scale > 1) this.view = fitImageView(this.original, this.viewport, this.view.scale,
              this.startX + event.offsetX, this.startY + event.offsetY);
          }),
        TapGesture().onAction(() => { this.toggleZoom(); })
      ))
  }
  @Builder private picture() {
    if (this.failed) {
      Column({ space: 5 }) {
        Text(this.failureText).fontSize(14).textAlign(TextAlign.Center).padding({ left: 12, right: 12 })
          .fontColor(this.full ? '#E1E7F0' : this.muted)
        Button(this.label('重新加载', 'Retry')).fontSize(15).height(44)
          .backgroundColor(Color.Transparent).fontColor(this.full ? '#9DCCFF' : this.link)
          .onClick(() => { this.load(); })
      }
    } else if (this.pixels) {
      if (this.full) {
        this.enlarged()
      } else {
        Stack({ alignContent: Alignment.BottomEnd }) {
          Image(this.pixels).width('100%').height('100%').objectFit(ImageFit.Contain)
            .onError(() => { this.renderFailed(); })
          Text(this.label('查看大图', 'View image')).fontSize(12).fontColor(Color.White)
            .padding({ left: 10, right: 10, top: 5, bottom: 5 }).backgroundColor('#B315233B').borderRadius(14)
            .margin(8)
        }.width('100%').height('100%').accessibilityGroup(true)
          .accessibilityText(this.file.name + ' · ' + this.label('查看大图', 'View image'))
          .onClick(() => { if (this.valid()) this.toggle(); })
      }
    } else {
      LoadingProgress().width(32).height(32).color(this.full ? '#BECFE4' : this.link)
    }
  }
  @Builder private saveButton() {
    Button(this.saving ? this.label('正在保存', 'Saving…') : this.saveFailed ?
      this.label('保存失败，重试', 'Retry saving') : this.saved ? this.label('已保存', 'Saved') : this.label('保存原图', 'Save original'))
      .fontSize(14).height(44).backgroundColor(Color.Transparent).fontColor(this.full ? '#9DCCFF' : this.link)
      .enabled(!this.saving).onClick(() => { this.save(); })
  }
  build() {
    if (this.full) {
      Column() {
        Row({ space: 8 }) {
          Button() { SymbolGlyph($r('sys.symbol.chevron_left')).fontSize(20).fontColor([Color.White]) }
            .width(44).height(44).backgroundColor(Color.Transparent)
            .accessibilityText(this.label('返回聊天', 'Back to chat')).onClick(() => { this.toggle(); })
          Text(this.file.name).layoutWeight(1).fontColor(Color.White).fontSize(16)
            .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).wordBreak(WordBreak.BREAK_ALL)
          if (this.pixels) {
            Button(this.zoomLabel()).height(44).fontSize(15).fontColor('#9DCCFF').backgroundColor(Color.Transparent)
              .onClick(() => { this.toggleZoom(); })
          }
        }.width('100%').padding({ top: 8, right: 16, bottom: 8, left: 4 })
        Stack() { this.picture() }.layoutWeight(1).width('100%')
        Row() {
          Text(this.view.scale > 1 ? this.label('拖动查看细节', 'Drag to explore') :
            (this.file.size >= 1048576 ? (this.file.size / 1048576).toFixed(1) + ' MB' :
            Math.ceil(this.file.size / 1024).toString() + ' KB')).fontSize(14).fontColor('#CAD4E3').layoutWeight(1)
          this.saveButton()
        }.width('100%').padding({ top: 8, right: 8, bottom: 12, left: 20 })
      }.width('100%').height('100%').backgroundColor('#101620')
    } else {
      Column() {
        Stack() { this.picture() }.width('100%').height(154).borderRadius(12).clip(true).backgroundColor('#12000000')
          .onVisibleAreaChange([0, 0.01], (visible: boolean, ratio: number) => { this.setInViewport(visible && ratio > 0); })
        Row() {
          Text(this.file.name).layoutWeight(1).fontColor(this.foreground).fontSize(13)
            .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).wordBreak(WordBreak.BREAK_ALL)
          this.saveButton()
        }.width('100%').padding({ left: 6 })
      }.width('100%').constraintSize({ maxWidth: 264 }).padding({ top: 6, left: 6, right: 6 })
        .backgroundColor(this.surface).borderRadius(16)
    }
  }
}
