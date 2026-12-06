import { useState, useRef, useEffect } from 'react';
import Icon from '@/components/Icon';

import { FISCAL_DIVISION_GROUPS as GROUPS, FISCAL_DIVISIONS as ALL_OPTIONS, fiscalDivisionLabel, type FiscalDivisionGroup as Group, type FiscalDivisionOption as Option } from '@/lib/fiscal-divisions';

// eslint-disable-next-line react-refresh/only-export-components -- kept here for the existing imports
export { fiscalDivisionLabel };

interface Props {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}

export default function FiscalDivisionSelect({ value, onChange, placeholder = 'Rechercher une division…' }: Props) {
  const [open, setOpen]   = useState(false);
  const [query, setQuery] = useState('');
  const containerRef      = useRef<HTMLDivElement>(null);
  const inputRef          = useRef<HTMLInputElement>(null);

  const selectedLabel = ALL_OPTIONS.find(o => o.value === value)?.label ?? '';

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
        setQuery('');
      }
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  function openDropdown() {
    setOpen(true);
    setQuery('');
    setTimeout(() => inputRef.current?.focus(), 0);
  }

  function select(opt: Option) {
    onChange(opt.value);
    setOpen(false);
    setQuery('');
  }

  function clear(e: React.MouseEvent) {
    e.stopPropagation();
    onChange('');
    setOpen(false);
    setQuery('');
  }

  const q = query.toLowerCase();
  const filtered: Group[] = GROUPS.map(g => ({
    ...g,
    options: g.options.filter(o =>
      o.label.toLowerCase().includes(q) ||
      o.value.toLowerCase().includes(q) ||
      g.label.toLowerCase().includes(q)
    ),
  })).filter(g => g.options.length > 0);

  return (
    <div ref={containerRef} style={{ position: 'relative' }}>
      <div
        className="form-input"
        onClick={openDropdown}
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', userSelect: 'none', minHeight: 37 }}
      >
        <span style={{ color: selectedLabel ? 'var(--color-text-primary)' : 'var(--color-text-tertiary)', fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {selectedLabel || placeholder}
        </span>
        <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0, marginLeft: 6 }}>
          {value && (
            <span
              onMouseDown={clear}
              style={{ display: 'flex', alignItems: 'center', padding: 2, borderRadius: 4, color: 'var(--color-text-tertiary)', cursor: 'pointer' }}
            >
              <Icon name="x" size={13} />
            </span>
          )}
          <Icon name="chevron-down" size={14} style={{ color: 'var(--color-text-tertiary)', transition: 'transform .12s', transform: open ? 'rotate(180deg)' : 'none' }} />
        </span>
      </div>

      {open && (
        <div style={{
          position: 'absolute', top: 'calc(100% + 4px)', left: 0, right: 0, zIndex: 9999,
          background: 'var(--color-background-primary)',
          border: '0.5px solid var(--color-border-secondary)',
          borderRadius: 'var(--border-radius-md)',
          boxShadow: 'var(--shadow-md, 0 4px 16px rgba(0,0,0,.12))',
          overflow: 'hidden',
        }}>
          <div style={{ padding: '8px 10px', borderBottom: '0.5px solid var(--color-border-tertiary)', display: 'flex', alignItems: 'center', gap: 7 }}>
            <Icon name="search" size={13} style={{ color: 'var(--color-text-tertiary)', flexShrink: 0 }} />
            <input
              ref={inputRef}
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Filtrer…"
              style={{ border: 'none', outline: 'none', background: 'transparent', fontSize: 12.5, color: 'var(--color-text-primary)', fontFamily: 'var(--font-sans)', width: '100%' }}
            />
          </div>

          <div style={{ maxHeight: 260, overflowY: 'auto' }}>
            {filtered.length === 0 ? (
              <div style={{ padding: '14px', fontSize: 12.5, color: 'var(--color-text-tertiary)', textAlign: 'center' }}>Aucun résultat</div>
            ) : filtered.map(group => (
              <div key={group.label}>
                <div style={{ padding: '8px 12px 4px', fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.6, color: 'var(--color-text-tertiary)' }}>
                  {group.label}
                </div>
                {group.options.map(opt => (
                  <div
                    key={opt.value}
                    onMouseDown={() => select(opt)}
                    style={{
                      padding: '8px 14px',
                      fontSize: 12.5,
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      background: opt.value === value ? 'var(--brand-tint)' : 'transparent',
                      color: opt.value === value ? 'var(--brand)' : 'var(--color-text-primary)',
                      fontWeight: opt.value === value ? 600 : 400,
                    }}
                    onMouseEnter={e => { if (opt.value !== value) (e.currentTarget as HTMLDivElement).style.background = 'var(--color-background-secondary)'; }}
                    onMouseLeave={e => { if (opt.value !== value) (e.currentTarget as HTMLDivElement).style.background = 'transparent'; }}
                  >
                    <span>{opt.label}</span>
                    {opt.value === value && <Icon name="check" size={13} />}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
