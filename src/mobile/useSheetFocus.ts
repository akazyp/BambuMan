import { useLayoutEffect } from 'react';

/** 外接键盘和辅助功能只在当前可见抽屉内导航。初始焦点不打开虚拟键盘。 */
export function useSheetFocus(active: string) {
  useLayoutEffect(() => {
    if (!active) return;
    const sheets = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]'));
    const sheet = sheets.reverse().find((s) => !s.closest('[hidden]'));
    if (!sheet) return;
    const origin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    sheet.tabIndex = -1;
    const focusable = () =>
      Array.from(
        sheet.querySelectorAll<HTMLElement>(
          'button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href],[tabindex="0"]',
        ),
      ).filter((el) => el.getClientRects().length && !el.closest('[inert],[hidden]'));
    const handle = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        sheet.querySelector<HTMLButtonElement>('[data-close-sheet]')?.click();
        return;
      }
      if (event.key !== 'Tab') return;
      const list = focusable();
      const first = list[0] ?? sheet;
      const last = list[list.length - 1] ?? sheet;
      const focused = document.activeElement;
      if (
        !sheet.contains(focused) ||
        focused === sheet ||
        (event.shiftKey ? focused === first : focused === last)
      ) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener('keydown', handle);
    if (!sheet.contains(document.activeElement)) sheet.focus({ preventScroll: true });
    return () => {
      document.removeEventListener('keydown', handle);
      requestAnimationFrame(() => {
        if (
          origin?.isConnected &&
          !origin.closest('[inert],[hidden]') &&
          (document.activeElement === document.body ||
            document.activeElement?.getAttribute('role') === 'dialog')
        ) {
          origin.focus({ preventScroll: true });
        }
      });
    };
  }, [active]);
}
