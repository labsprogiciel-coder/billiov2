// The Coffre's import zone (PRO-193): drop several files or pick them; each is then read automatically.
// Never a form to type the values in.

import { useState, type RefObject } from 'react';
import Icon from '@/components/Icon';
import { VAULT_ACCEPT } from '@/lib/vault';

interface VaultDropProps {
  onFiles: (files: File[]) => void;
  /** Files of the current import still being processed. */
  queued: number;
  /** The hidden file input, so the page's « Importer des documents » button opens it too. */
  inputRef: RefObject<HTMLInputElement | null>;
}

export default function VaultDrop({ onFiles, queued, inputRef }: VaultDropProps) {
  const [over, setOver] = useState(false);

  return (
    <div
      className={`vault-drop${over ? ' over' : ''}`}
      onDragOver={e => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; if (!over) setOver(true); }}
      onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
      onDrop={e => {
        e.preventDefault();
        setOver(false);
        const files = Array.from(e.dataTransfer.files ?? []);
        if (files.length) onFiles(files);
      }}
    >
      <Icon name="upload" size={20} ariaHidden />
      <div className="vault-drop-text">
        <b>Déposez vos reçus, factures et relevés ici</b>, ou{' '}
        <button type="button" className="dt-linkcell" onClick={() => inputRef.current?.click()}>parcourez</button>
        <div className="vault-drop-hint">PDF ou photo (JPG, PNG, WebP), 10 Mo max. Billio lit chaque document pour vous.</div>
      </div>
      {queued > 0 && (
        <span className="vault-drop-queue" role="status">
          <Icon name="sparkles" size={13} className="ai-mark" ariaHidden />
          Lecture de {queued} document{queued > 1 ? 's' : ''}…
        </span>
      )}
      <input
        ref={inputRef} type="file" multiple accept={VAULT_ACCEPT} hidden
        onChange={e => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (files.length) onFiles(files);
        }}
      />
    </div>
  );
}
