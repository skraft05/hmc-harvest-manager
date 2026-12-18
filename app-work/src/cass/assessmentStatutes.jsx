import { h } from './react.js'
import States from './cornCheckoffStates.cjs'

const SOURCE_LABEL = {
  official: 'Official state text',
  mirror: 'Published copy of official text',
  secondary: 'Board or association document',
}

export function GoverningStatutes({ cfg }) {
  const statutes = States.getGoverningStatutes(cfg)
  if (!cfg.hasAssessment || statutes.length === 0) return null
  const unsourced = cfg.statuteSourcing === 'partial'
  return (
    <section className="cass-governing-statutes" data-governing-statutes="1" style={{ marginTop: 10 }}>
      <h4 style={{ margin: '0 0 6px', fontSize: '0.95rem' }}>Governing statutes</h4>
      {unsourced ? (
        <p className="muted" data-statute-unsourced="1" style={{ margin: '0 0 6px' }}>
          <strong>Official text not confirmed for every element of this assessment.</strong> {cfg.statuteNotes}
        </p>
      ) : null}
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 10 }}>
        {statutes.map((s) => (
          <li key={s.citation} data-statute={s.citation}>
            <div>
              <strong>{s.citation}</strong> — {s.title}
            </div>
            <blockquote className="muted" style={{ margin: '4px 0', paddingLeft: 10, borderLeft: '3px solid var(--border, #ccc)' }}>
              {s.quote}
            </blockquote>
            <div className="muted" style={{ fontSize: '0.82rem' }}>
              <a href={s.url} target="_blank" rel="noreferrer">{s.url}</a> · {SOURCE_LABEL[s.source] || s.source}
            </div>
          </li>
        ))}
      </ul>
      {!unsourced && cfg.statuteNotes ? (
        <p className="muted" style={{ margin: '6px 0 0', fontSize: '0.85rem' }}>{cfg.statuteNotes}</p>
      ) : null}
    </section>
  )
}

export function AssessmentDisclaimer({ cfg }) {
  if (!cfg.hasAssessment) return null
  return (
    <p className="muted" data-assessment-disclaimer="1" style={{ margin: '8px 0 0', fontSize: '0.85rem', lineHeight: 1.45 }}>
      {States.ASSESSMENT_DISCLAIMER}
    </p>
  )
}
