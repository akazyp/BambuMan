import React from 'react';
import { userGuide } from '@shared/guidance';
import { Button } from './ui';

/** 界面出错时不白屏：不显示技术原文，并给出可执行的下一步 */
export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[ErrorBoundary]', error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const guide = userGuide(error);
    return (
      <div className="app-drag flex h-full flex-col items-center justify-center gap-3 px-10 text-center">
        <h1 className="text-xl font-semibold">这个页面出了点问题</h1>
        <p className="app-no-drag max-w-md rounded-lg bg-white/6 px-4 py-2.5 text-sm leading-relaxed text-dim">
          {guide}
        </p>
        <div className="mt-3 flex gap-2">
          <Button kind="primary" onClick={() => location.reload()}>
            重新载入
          </Button>
          <Button onClick={() => void window.bambuApi?.openDataDir().catch(() => {})}>打开数据文件夹</Button>
        </div>
      </div>
    );
  }
}
