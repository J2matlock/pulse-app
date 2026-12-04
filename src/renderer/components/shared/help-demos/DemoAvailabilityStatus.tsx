import { DemoWrapper } from './DemoWrapper'
import { useVocab } from '../../../hooks/useVocab'
import { AVAILABILITY_LABELS } from '../../../../shared/availability'

export function DemoAvailabilityStatus() {
  const { t } = useVocab(null)
  const statuses = [
    { name: 'Northside Hardware', org: 'Parts supplier', status: AVAILABILITY_LABELS.accepting, stale: false, color: '#22c55e', bg: 'bg-green-100 dark:bg-green-900/30', text: 'text-green-700 dark:text-green-400' },
    { name: 'Sharp Edge Repair', org: 'Blade sharpening', status: AVAILABILITY_LABELS.waitlist, stale: false, color: '#f59e0b', bg: 'bg-amber-100 dark:bg-amber-900/30', text: 'text-amber-700 dark:text-amber-400' },
    { name: 'Valley Small Engines', org: 'Engine repair', status: AVAILABILITY_LABELS.full, stale: true, color: '#ef4444', bg: 'bg-red-100 dark:bg-red-900/30', text: 'text-red-700 dark:text-red-400' },
    // Not known yet: the app shows no chip, not a grey "Unknown"
    { name: 'Maple Street Makers', org: 'Volunteer group', status: null, stale: false, color: '#94a3b8', bg: '', text: '' },
  ]
  return (
    <DemoWrapper>
      <style>{`
        @keyframes avCard {
          0%, 5% { opacity: 0; transform: translateY(8px); }
          15%, 80% { opacity: 1; transform: translateY(0); }
          90%, 100% { opacity: 0; transform: translateY(8px); }
        }
        @keyframes avStaleness {
          0%, 60% { opacity: 0; }
          70%, 85% { opacity: 1; }
          95%, 100% { opacity: 0; }
        }
      `}</style>
      <div className="text-sm font-medium text-slate-500 dark:text-slate-400 mb-2">{t('contact', { cap: true })} availability statuses</div>
      <div className="space-y-1.5">
        {statuses.map((s, i) => (
          <div
            key={s.name}
            className="flex items-center gap-3 bg-white dark:bg-slate-800 rounded-lg px-3 py-2 border border-slate-200 dark:border-slate-700"
            style={{ animation: `avCard 9s ease ${i * 0.6}s infinite`, fontSize: 15 }}
          >
            {/* Color stripe */}
            <div className="w-1 h-8 rounded-full shrink-0" style={{ background: s.color }} />
            <div className="flex-1 min-w-0">
              <div className="font-medium text-slate-700 dark:text-slate-300 truncate">{s.name}</div>
              <div className="text-sm text-slate-500 dark:text-slate-400">{s.org}</div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {s.status && (
                <span className={`px-2 py-0.5 rounded-full text-sm font-medium ${s.bg} ${s.text}`}>
                  {s.status}
                </span>
              )}
              {s.stale && (
                <span
                  className="text-sm text-red-600 dark:text-red-400"
                  style={{ animation: `avStaleness 9s ease ${i * 0.6}s infinite` }}
                >
                  Checked 90d ago
                </span>
              )}
            </div>
          </div>
        ))}
      </div>
    </DemoWrapper>
  )
}
