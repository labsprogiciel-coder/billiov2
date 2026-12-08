// The green « Annuler » lines of one spot of a client record (src/lib/record-lines.ts).

import ConfirmRow from '@/components/ConfirmRow';
import { linesAt, type RecordLine } from '@/lib/record-lines';

export default function RecordLines({ lines, clientCode, where, className = 'cr-lines' }: {
  lines?: readonly RecordLine[];
  clientCode?: string;
  where: string;
  className?: string;
}) {
  const here = linesAt(lines, clientCode, where);
  if (here.length === 0) return null;
  return (
    <div className={className}>
      {here.map(l => (
        <ConfirmRow key={l.id} text={l.text} sub={l.sub} onUndo={l.onUndo} onExpire={l.onExpire} countdown={l.countdown} />
      ))}
    </div>
  );
}
