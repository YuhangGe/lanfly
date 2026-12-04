import { formatBytes, previewImageType, type TransferView } from '@lanfly/common';
import { ref, t, vm } from 'jinge';

import { openReceivedFile } from '../service/api';
import Button from './Button';
import Dialog from './Dialog';

function imageUrl(id: string) {
  return `/api/v1/local/transfers/${encodeURIComponent(id)}/image`;
}

async function clipboardPng(image: HTMLImageElement): Promise<Blob> {
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No canvas context');
  context.drawImage(image, 0, 0);
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('PNG encoding failed'))),
      'image/png',
    ),
  );
}

export default function SavedFileMessage(props: {
  transfer: TransferView;
  icon: string;
  onNotice: (text: string, kind: 'success' | 'error') => void;
}) {
  const model = vm({ preview: false, imageFailed: false });
  const thumbnail = ref<HTMLImageElement>();

  async function open(action: 'open' | 'reveal') {
    const [error] = await openReceivedFile(props.transfer.id, action);
    if (error) props.onNotice(error.message, 'error');
  }

  async function copyImage() {
    try {
      if (!thumbnail.value || !navigator.clipboard?.write || typeof ClipboardItem === 'undefined')
        throw new Error('Image clipboard unavailable');
      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': clipboardPng(thumbnail.value) }),
      ]);
      props.onNotice(t('已复制图片'), 'success');
    } catch {
      props.onNotice(t('复制失败'), 'error');
    }
  }

  return (
    <div className="flex w-[min(300px,68vw)] items-center gap-2">
      {previewImageType(props.transfer.file) && !model.imageFailed && (
        <button
          type="button"
          className="absolute inset-0 cursor-zoom-in rounded-[inherit] focus-visible:outline-blue-40"
          aria-label={t('查看大图')}
          title={t('查看大图')}
          on:click={() => {
            model.preview = true;
          }}
        />
      )}
      <div className="pointer-events-none grid size-10 shrink-0 place-items-center overflow-hidden rounded-[7px] bg-neutral-60 text-blue-40">
        {previewImageType(props.transfer.file) && !model.imageFailed ? (
          <img
            ref={thumbnail}
            src={imageUrl(props.transfer.id)}
            alt=""
            loading="lazy"
            decoding="async"
            className="size-full object-cover"
            on:error={() => {
              model.imageFailed = true;
            }}
          />
        ) : (
          <span className={`${props.icon} text-[20px]`} aria-hidden="true" />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[12.5px] font-medium" title={props.transfer.savedName}>
          {props.transfer.savedName}
        </div>
        <div className="mt-0.5 text-[10.5px] text-neutral-90">
          {formatBytes(props.transfer.file.size)} · {t('已保存')}
        </div>
      </div>
      <div className="relative flex shrink-0 items-center text-neutral-90">
        <Button
          size="icon"
          className="rounded-control hover:text-neutral-120"
          title={t('打开文件夹')}
          aria-label={t('打开文件夹')}
          on:click={() => void open('reveal')}
        >
          <span className="icon-[codicon--folder-opened]" aria-hidden="true" />
        </Button>
        <Button
          size="icon"
          className="rounded-control hover:text-neutral-120"
          title={t('打开文件')}
          aria-label={t('打开文件')}
          on:click={() => void open('open')}
        >
          <span className="icon-[codicon--go-to-file]" aria-hidden="true" />
        </Button>
        {previewImageType(props.transfer.file) && !model.imageFailed && (
          <Button
            size="icon"
            className="rounded-control hover:text-neutral-120"
            title={t('复制图片')}
            aria-label={t('复制图片')}
            on:click={() => void copyImage()}
          >
            <span className="icon-[codicon--copy]" aria-hidden="true" />
          </Button>
        )}
      </div>
      {model.preview && (
        <Dialog
          placement="center"
          size="screen"
          title={props.transfer.savedName ?? props.transfer.file.name}
          onClose={() => {
            model.preview = false;
          }}
        >
          <img
            src={imageUrl(props.transfer.id)}
            alt={props.transfer.file.name}
            className="mx-auto block max-h-[78dvh] max-w-full object-contain"
          />
        </Dialog>
      )}
    </div>
  );
}
