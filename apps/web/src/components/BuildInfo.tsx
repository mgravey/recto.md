const build =
  typeof __RECTO_BUILD__ === 'undefined' ? { date: 'dev', timestamp: '', commit: undefined } : __RECTO_BUILD__;
const tooltip = [
  build.date === 'dev' ? 'Development server' : `Built ${build.timestamp} (UTC)`,
  build.commit && `Commit ${build.commit}`,
]
  .filter(Boolean)
  .join(' · ');

export function BuildInfo({ full = false }: { full?: boolean }) {
  return (
    <span className="build-info" title={tooltip}>
      {full ? `Recto · build ${build.date}${build.commit ? ` · ${build.commit}` : ''}` : `Build ${build.date}`}
    </span>
  );
}
