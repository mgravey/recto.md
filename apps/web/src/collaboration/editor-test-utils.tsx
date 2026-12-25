import { workspacePath } from '@recto/core';
import { defaultSettings } from '@recto/settings';
import { useSharedEditors } from './SharedEditor.js';

type Options = Parameters<typeof useSharedEditors>[0];

export function SharedEditor({
  sourceProps,
  settings = defaultSettings(),
  ...options
}: Omit<Options, 'settings' | 'sourceProps'> & {
  settings?: Options['settings'];
  sourceProps?: Partial<Options['sourceProps']>;
}) {
  const editors = useSharedEditors({
    ...options,
    settings,
    sourceProps: {
      path: workspacePath('doc.md'),
      value: options.draft.getSnapshot().source.replaceAll('\r\n', '\n'),
      workspacePaths: [],
      blocks: [],
      dark: false,
      showTrackChanges: false,
      search: '',
      regularExpression: false,
      fontFamily: settings.sourceFont,
      fontSize: settings.sourceFontSize,
      scrollAlignment: 'center',
      onFind() {},
      onSave() {},
      onScroll() {},
      ...sourceProps,
    },
  });
  return (
    <>
      <section hidden={options.hideSource}>{editors.source}</section>
      {editors.visual}
    </>
  );
}
