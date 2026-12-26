import { Fragment } from 'react'

type Value = unknown

// Keys of an action written in code: shown with words
const LABELS: Record<string, string> = {
  name: 'Nom', renamedFrom: 'Ancien nom', level: 'Niveau', added: 'Permissions ajoutées', removed: 'Permissions retirées', inherit: 'Hérite des rangs inférieurs',
  syncRoles: 'Rôles synchronisés', freeOrder: 'Rôle déplaçable librement', allPermissions: 'Toutes les permissions', rank: 'Rang', roles: 'Rôles', role: 'Rôle', reason: 'Raison', user: 'Membre', member: 'Membre',
  username: 'Compte', duration: 'Durée', expiresAt: 'Fin', scope: 'Portée', status: 'Statut', position: 'Poste', count: 'Nombre', enabled: 'Activé', channel: 'Salon',
  message: 'Message', title: 'Titre', mode: 'Mode', open: 'Ouvert', servers: 'Serveurs', size: 'Taille', rating: 'Note', subject: 'Sujet', category: 'Catégorie',
  target_name: 'Cible', admin_name: 'Staff', action: 'Action', coords: 'Position', amount: 'Montant', item: 'Objet', items: 'Objets', vehicle: 'Véhicule', plate: 'Plaque',
  job: 'Métier', grade: 'Grade', gang: 'Gang', money: 'Argent', type: 'Type', note: 'Note', description: 'Description', from: 'Depuis', to: 'Vers', x: 'x', y: 'y', z: 'z',
}

const label = (key: string) => LABELS[key] ?? key.replace(/_/g, ' ')
const isPair = (v: Value): v is [Value, Value] => Array.isArray(v) && v.length === 2 && v.every((x) => x === null || typeof x !== 'object')
const empty = (v: Value) => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v as object).length)

function text(value: Value): string {
  if (typeof value === 'boolean') return value ? 'oui' : 'non'
  if (typeof value === 'number') return Number.isInteger(value) && value > 1_000_000_000_000 && value < 4_000_000_000_000 ? new Date(value).toLocaleString('fr-FR') : value.toLocaleString('fr-FR')
  return String(value)
}

function Shown({ value, changed }: { value: Value; changed: boolean }) {
  if (changed && isPair(value)) {
    return <span><span className='text-muted-foreground line-through'>{text(value[0] ?? '—')}</span> → <b>{text(value[1] ?? '—')}</b></span>
  }
  if (Array.isArray(value)) {
    if (value.every((v) => v === null || typeof v !== 'object')) {
      return <span className='flex flex-wrap gap-1'>{value.map((v, i) => <code key={i} className='rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]'>{text(v)}</code>)}</span>
    }
    return <div className='grid gap-1.5'>{value.map((v, i) => <div key={i} className='rounded-md border px-2 py-1.5'><Shown value={v} changed={false} /></div>)}</div>
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, Value>).filter(([, v]) => !empty(v))
    return (
      <dl className='grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-0.5'>
        {entries.map(([k, v]) => <Fragment key={k}><dt className='text-muted-foreground'>{label(k)}</dt><dd className='break-words'><Shown value={v} changed={false} /></dd></Fragment>)}
      </dl>
    )
  }
  return <span className='break-words whitespace-pre-wrap'>{text(value)}</span>
}

/**
 * Every field of an action, one per line: fixed rows first, then whatever the action recorded.
 * `changes`: a [before, after] pair is shown as a change (panel actions); game data keeps its pairs as lists.
 */
export function DetailRows({ rows = [], details, changes = false }: { rows?: [string, Value][]; details?: Record<string, Value> | null; changes?: boolean }) {
  const fixed = rows.filter(([, v]) => !empty(v))
  const said = new Set(fixed.map(([, v]) => (typeof v === 'string' ? v : null)))
  // What the fixed rows already say is not repeated
  const extra = Object.entries(details ?? {}).filter(([, v]) => !empty(v) && !(typeof v === 'string' && said.has(v)))
  if (!fixed.length && !extra.length) return <p className='text-xs text-muted-foreground'>Aucun détail enregistré pour cette action.</p>
  return (
    <dl className='grid grid-cols-[minmax(0,1fr)] gap-x-4 gap-y-1.5 text-xs sm:grid-cols-[max-content_minmax(0,1fr)]'>
      {fixed.map(([k, v]) => <Fragment key={`f:${k}`}><dt className='text-muted-foreground'>{k}</dt><dd><Shown value={v} changed={false} /></dd></Fragment>)}
      {extra.map(([k, v]) => <Fragment key={k}><dt className='text-muted-foreground'>{label(k)}</dt><dd><Shown value={v} changed={changes} /></dd></Fragment>)}
    </dl>
  )
}
