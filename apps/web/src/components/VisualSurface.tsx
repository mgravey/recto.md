import type { CSSProperties, ReactNode, Ref } from 'react';
import { fontStack, type ViewerFont } from './dom-utils.js';

/** Keep typography and accessibility identical for both Visual editing engines. */
export function VisualSurface({
  ref,
  fontFamily,
  fontSize,
  lineHeight,
  justified,
  className,
  children,
}: {
  ref: Ref<HTMLDivElement>;
  fontFamily: ViewerFont;
  fontSize: number;
  lineHeight: number | undefined;
  justified: boolean;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div
      className={['visual-editor', className, justified && 'justified'].filter(Boolean).join(' ')}
      ref={ref}
      aria-label="Visual Markdown editor"
      style={
        {
          lineHeight: lineHeight || undefined,
          '--viewer-font': fontStack(fontFamily),
          '--viewer-size': `${fontSize}px`,
        } as CSSProperties
      }
    >
      {children}
    </div>
  );
}
