const RESULT_CARD_LABELS = {
  summary: 'Summary',
  claim: 'Claim Details',
  analysis: 'Financial Analysis',
}

export function ResultsPanel({ type = 'summary', children }) {
  const title = RESULT_CARD_LABELS[type] ?? 'Result'

  return (
    <aside className="rounded-lg border bg-card p-4 text-card-foreground">
      <h2 className="text-sm font-medium">{title}</h2>
      <div className="mt-2 text-sm text-muted-foreground">
        {children ?? 'Structured results for the selected item will render here.'}
      </div>
    </aside>
  )
}
