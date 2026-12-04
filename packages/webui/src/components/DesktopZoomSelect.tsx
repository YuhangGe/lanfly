import { onMount, ref, t, vm } from 'jinge';

import type { DesktopZoom } from '../service/desktop-viewport';

const scales = vm<DesktopZoom[]>(['fit', 'actual', '1.25', '1.5', '2', '3']);

function label(scale: DesktopZoom) {
  if (scale === 'fit') return t('适应窗口');
  if (scale === 'actual') return t('原始像素');
  return `${Number(scale) * 100}%`;
}

function icon(scale: DesktopZoom) {
  if (scale === 'fit') return 'icon-[codicon--layout-centered]';
  if (scale === 'actual') return 'icon-[codicon--target]';
  return 'icon-[codicon--zoom-in]';
}

export default function DesktopZoomSelect(props: {
  value: DesktopZoom;
  onChange: (scale: DesktopZoom) => void;
}) {
  const model = vm({ open: false });
  const root = ref<HTMLDivElement>();
  const close = () => {
    model.open = false;
  };

  onMount(() => {
    const outside = (event: PointerEvent) => {
      if (!root.value?.contains(event.target as Node)) close();
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('fullscreenchange', close);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('fullscreenchange', close);
    };
  });

  return (
    <div
      ref={root}
      className="relative flex flex-col items-center"
      on:pointerDown={(event) => event.preventDefault()}
      on:pointerLeave={(event) => {
        if (document.fullscreenElement && event.pointerType === 'mouse') close();
      }}
    >
      <button
        type="button"
        tabIndex={-1}
        className="desktop-zoom-trigger flex h-8 cursor-pointer items-center gap-0.5 rounded-control px-1 text-[17px] hover:bg-white/5"
        aria-label={t('缩放')}
        title={`${t('缩放')} · ${label(props.value)}`}
        aria-expanded={model.open}
        aria-haspopup="listbox"
        on:click={() => {
          model.open = !model.open;
        }}
      >
        <span className={icon(props.value)} aria-hidden="true" />
        <span
          className="desktop-zoom-chevron icon-[codicon--chevron-down] text-[11px]"
          aria-hidden="true"
        />
      </button>
      {model.open && (
        <div
          role="listbox"
          aria-label={t('缩放')}
          className="desktop-zoom-options absolute top-full left-0 z-50 mt-1 grid w-32 grid-cols-3 gap-0.5 rounded-control border border-neutral-60 bg-neutral-30 p-1 shadow-toolbar"
        >
          {scales.map((scale) => (
            <button
              key={scale}
              type="button"
              tabIndex={-1}
              role="option"
              aria-selected={scale === props.value}
              aria-label={label(scale)}
              title={label(scale)}
              className={`grid h-8 cursor-pointer place-items-center rounded-control text-[11px] tabular-nums hover:bg-white/10 ${scale === props.value ? 'bg-white/10 text-blue-40' : 'text-neutral-100'}`}
              on:click={() => {
                close();
                props.onChange(scale);
              }}
            >
              {scale === 'fit' || scale === 'actual' ? (
                <span className={`${icon(scale)} text-[16px]`} aria-hidden="true" />
              ) : (
                `${scale}×`
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
