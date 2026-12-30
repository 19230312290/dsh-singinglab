import React, { useLayoutEffect, useRef, useState } from 'react';
import { Icon } from './icons';

interface Props {
  label: string;
  value: string;
  items: { id: string; name: string }[];
  disabled: boolean;
  sort?: boolean;
  onPick(id: string): void;
}

export function LibraryPicker({ label, value, items, disabled, sort, onPick }: Props) {
  const button = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const selected = items.find(item => item.id === value);
  const close = () => {
    dialog.current?.close();
    setOpen(false);
    button.current?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    if (!open) return;
    const menu = dialog.current!;
    const trigger = button.current!;
    const root = trigger.closest('.sl-root') ?? document.documentElement;
    const place = () => {
      const box = trigger.getBoundingClientRect();
      const host = root.getBoundingClientRect();
      const left = Math.max(0, host.left) + 6, right = Math.min(window.innerWidth, host.right) - 6;
      const below = Math.min(window.innerHeight, host.bottom) - box.bottom - 12;
      const above = box.top - Math.max(0, host.top) - 12;
      const height = Math.min(334, menu.scrollHeight + 2);
      const up = below < height && above > below;
      const width = Math.min(sort ? 184 : Math.max(232, box.width), right - left);
      menu.style.width = width + 'px';
      menu.style.maxHeight = Math.max(0, Math.min(334, up ? above : below)) + 'px';
      menu.style.left = Math.max(left, Math.min(right - width, sort ? box.right - width : box.left)) + 'px';
      menu.style.top = (up ? box.top - 6 - menu.offsetHeight : box.bottom + 6) + 'px';
    };
    menu.showModal();
    place();
    menu.querySelector<HTMLElement>('[aria-selected=true]')?.focus();
    const observer = new ResizeObserver(place);
    observer.observe(root);
    observer.observe(trigger);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      menu.close();
    };
  }, [open]);

  return <>
    <button ref={button} className={sort ? 'sl-sort-select' : 'sl-folder-select'} type="button" title={selected?.name}
      aria-haspopup="listbox" aria-label={label} aria-expanded={open} disabled={disabled} onClick={() => setOpen(true)}
      onKeyDown={e => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setOpen(true); }
      }}><span>{selected?.name}</span><Icon name="down" size={16} /></button>
    {open && <dialog ref={dialog} className="sl-picker" aria-label={label}
      onClick={e => {
        if (e.target !== e.currentTarget) return;
        const b = e.currentTarget.getBoundingClientRect();
        if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) close();
      }}
      onCancel={e => { e.preventDefault(); close(); }}
      onKeyDown={e => {
        const list = Array.from(e.currentTarget.querySelectorAll('button'));
        const i = list.indexOf(document.activeElement as HTMLButtonElement);
        if (e.key === 'Escape' || e.key === 'Tab') {
          e.preventDefault(); e.stopPropagation(); close(); return;
        }
        const index = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 :
          e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : null;
        if (index === null) return;
        e.preventDefault(); e.stopPropagation();
        list[Math.max(0, Math.min(index, list.length - 1))]?.focus();
      }}>
      <div role="listbox" aria-label={label}>
        {items.map(({ id, name }, i) => <button type="button" key={id} role="option" aria-selected={id === value}
          tabIndex={id === value ? 0 : -1} className={!sort && i === 2 ? 'sl-picker-separator' : ''} title={name}
          onClick={() => { close(); if (!disabled && id !== value) onPick(id); }}>
          <span>{name}</span>{id === value && <b aria-hidden>✓</b>}
        </button>)}
      </div>
    </dialog>}
  </>;
}
