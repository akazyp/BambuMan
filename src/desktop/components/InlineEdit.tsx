import React, { useId, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { userGuide } from '@shared/guidance';
import { fixedLocation, locationError } from '@shared/locationNames';
import { IconButton } from './ui';

interface InlineEditProps {
  value: string;
  label: string;
  inputLabel: string;
  title?: string;
  grams?: boolean;
  reset?: number;
  validate: (text: string) => string;
  onSave: (text: string) => Promise<void>;
}

/** 单值编辑保持在所在行。取消和输入法选字都不能触发写入。 */
export const InlineEdit: React.FC<InlineEditProps> = ({
  value,
  label,
  inputLabel,
  title,
  grams,
  reset,
  validate,
  onSave,
}) => {
  const [draft, setDraft] = useState<string | null>(null);
  const [failure, setFailure] = useState('');
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const cancelled = useRef(false);
  const control = useRef<HTMLButtonElement>(null);
  const errorId = useId();
  const normalize = (text: string) => (grams ? text.trim().normalize('NFKC') : text.trim());
  const problem = failure || (draft === null ? '' : validate(normalize(draft)));
  const finish = (focus: boolean) => {
    setDraft(null);
    setFailure('');
    if (focus) requestAnimationFrame(() => control.current?.focus({ preventScroll: true }));
  };
  const commit = async (raw: string, fromBlur: boolean) => {
    if (busy.current || cancelled.current) return;
    const text = normalize(raw);
    if (validate(text)) {
      if (fromBlur) finish(false);
      return;
    }
    if (text === value || (grams && Number(text) === Number(value))) {
      finish(!fromBlur);
      return;
    }
    busy.current = true;
    setPending(true);
    try {
      await onSave(text);
      finish(!fromBlur);
    } catch (err) {
      setDraft(raw);
      setFailure(userGuide(err, 'database'));
    } finally {
      busy.current = false;
      setPending(false);
    }
  };
  return (
    <span
      className={`inline-flex max-w-full flex-col align-middle ${grams ? 'items-end text-right' : 'w-full items-start text-left'}`}
    >
      {draft === null ? (
        <span className="inline-flex max-w-full items-center">
          {reset !== undefined && (
            <IconButton
              label={`恢复内置值 ${reset} g`}
              disabled={pending}
              onClick={() => {
                cancelled.current = false;
                void commit(String(reset), false);
              }}
            >
              <RotateCcw className="size-3.5" />
            </IconButton>
          )}
          <button
            type="button"
            ref={control}
            title={title ?? label}
            aria-label={label}
            disabled={pending}
            className={`editable-value min-h-8 truncate ${reset !== undefined ? 'text-accent' : ''}`}
            onClick={() => {
              cancelled.current = false;
              setDraft(value);
            }}
          >
            {value}
            {grams && ' g'}
          </button>
        </span>
      ) : (
        <span className={`flex max-w-full items-center gap-1.5 ${grams ? 'justify-end' : 'w-full'}`}>
          <input
            autoFocus
            aria-label={inputLabel}
            type="text"
            inputMode={grams ? 'numeric' : 'text'}
            spellCheck={false}
            autoComplete="off"
            value={draft}
            readOnly={pending}
            aria-invalid={!!problem}
            aria-describedby={problem ? errorId : undefined}
            className={`field min-w-0 px-2! text-sm! font-medium ${grams ? 'num w-[72px]! text-right' : ''} ${problem ? 'border-danger!' : ''}`}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              setDraft(e.target.value);
              setFailure('');
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
              if (e.key !== 'Escape' && e.key !== 'Enter') return;
              e.stopPropagation();
              e.preventDefault();
              if (busy.current) return;
              if (e.key === 'Escape') {
                cancelled.current = true;
                finish(true);
              } else void commit(e.currentTarget.value, false);
            }}
            onBlur={(e) => {
              if (!failure) void commit(e.currentTarget.value, true);
            }}
          />
          {grams && <span>g</span>}
        </span>
      )}
      {problem && (
        <span id={errorId} role="alert" className="my-1 text-[13px] font-normal text-danger">
          {problem}
        </span>
      )}
    </span>
  );
};

interface LocationNameProps {
  name: string;
  names: string[];
  onRename: (from: string, to: string) => Promise<void>;
}

export const LocationName: React.FC<LocationNameProps> = ({ name, names, onRename }) =>
  fixedLocation(name) ? (
    <span className="block truncate" title={name}>
      {name}
    </span>
  ) : (
    <InlineEdit
      value={name}
      label={`重命名 ${name}`}
      inputLabel="位置名称"
      title={`${name} · 点按改名，关联耗材同步更新`}
      validate={(next) => locationError(next, names, name)}
      onSave={(next) => onRename(name, next)}
    />
  );
