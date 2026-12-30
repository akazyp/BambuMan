import React, { useState } from 'react';
import { Settings2 } from 'lucide-react';
import { Button } from './ui';

// macOS 接受打开请求并不表示它能定位到子页，更不代表已经授权。
export function LocalNetworkHelp({ appName, retry }: { appName?: string; retry: string }) {
  const [state, setState] = useState<'idle' | 'opening' | 'manual' | 'failed'>('idle');
  if (!appName) return null;
  const open = async () => {
    if (state === 'opening') return;
    setState('opening');
    let timer: number | undefined;
    try {
      if (!window.bambuApi?.openLocalNetworkSettings) throw new Error('unavailable');
      await Promise.race([
        window.bambuApi.openLocalNetworkSettings(),
        new Promise<never>((_, reject) => {
          timer = window.setTimeout(reject, 5000);
        }),
      ]);
      setState('manual');
    } catch {
      setState('failed');
    } finally {
      window.clearTimeout(timer);
    }
  };
  return (
    <div className="mt-2 text-[13px] leading-relaxed text-dim">
      <Button disabled={state === 'opening'} onClick={() => void open()}>
        <Settings2 aria-hidden="true" className="size-4" />
        {state === 'opening' ? '正在打开…' : '打开「本地网络」设置'}
      </Button>
      <div role="status" aria-live="polite">
        {state !== 'idle' && (
          <div className="mt-2">
            {state === 'failed' && <p className="text-warn">未能自动打开，可再点一次或手动前往。</p>}
            <p>系统设置 → 隐私与安全性 → 本地网络</p>
            <p>
              请为<span className="font-medium text-fg">「{appName}」</span>开启访问。
              {appName === 'BambuMan' &&
                '若只有开发版或未列出正式版，且有「+」按钮，可添加「应用程序」里的 BambuMan。'}
            </p>
          </div>
        )}
      </div>
      <p className="mt-1.5">{retry}</p>
    </div>
  );
}
