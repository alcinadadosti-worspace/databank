/** Shown instead of an empty list when the data couldn't be loaded: "nothing found" would be a lie */
export default function LoadError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="card text-center py-8 space-y-3">
      <p className="text-sm text-red-400">Não consegui carregar os dados{message ? `: ${message}` : ''}</p>
      {onRetry && (
        <button type="button" onClick={onRetry} className="btn-secondary text-sm">Tentar de novo</button>
      )}
    </div>
  );
}
