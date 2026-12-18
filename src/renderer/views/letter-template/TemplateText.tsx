import React from 'react'

/**
 * Template text with each {{field}} as a readable chip, so it doesn't look like code.
 * `labels` gives plain names by placeholder ("{{my_name}}" → "Your name"); others are
 * spelled out from the placeholder itself.
 */
export function TemplateText({ content, labels }: { content: string; labels?: Record<string, string> }): React.ReactElement {
  const parts = content.split(/(\{\{[^{}]+\}\})/g)
  return (
    <div className="whitespace-pre-wrap wrap-anywhere text-base text-slate-800 dark:text-slate-200 leading-relaxed" data-testid="template-text">
      {parts.map((p, i) => {
        const m = p.match(/^\{\{\s*([^{}]+?)\s*\}\}$/)
        if (!m) return <React.Fragment key={i}>{p}</React.Fragment>
        const table = /^table\s*:\s*([^|]*)/i.exec(m[1]!)
        const plain = (key: string) => key.replace(/^field:/, '').replace(/[_:]+/g, ' ').trim()
        // {{if field:Sales tax}}: the line it's on is left out when that is blank or 0
        const cond = /^if\s+(.+)$/i.exec(m[1]!)
        const label = labels?.[`{{${m[1]!}}}`] ?? (table ? `Table: ${table[1]!.trim()}` : cond ? `Only if ${plain(cond[1]!)}` : plain(m[1]!))
        return (
          <span key={i} title={p} className="inline-block max-w-full px-1.5 mx-0.5 rounded-md border border-blue-300 dark:border-blue-700 bg-blue-50 dark:bg-blue-900/30 text-blue-800 dark:text-blue-200">
            {label}
          </span>
        )
      })}
    </div>
  )
}
