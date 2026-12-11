import type { Look } from '@/lib/looks';

/** A roster agent drawn in CSS pixels (the same look as in the world). */
export function Person({ look, big }: { look: Look; big?: boolean }) {
  return (
    <div className={'pp' + (big ? ' big' : '')} style={{ ['--skin' as string]: look[0], ['--hair' as string]: look[1], ['--shirt' as string]: look[2], ['--pants' as string]: look[3] }}>
      <i className="h" /><i className="f" /><i className="b" /><i className="l" />
    </div>
  );
}
