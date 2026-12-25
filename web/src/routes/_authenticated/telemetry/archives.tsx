import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Archive, ArrowLeft, Download, FileArchive, Rows3, Search, Shrink } from 'lucide-react'
import { api } from '@/lib/api'
import { useDebounced } from '@/hooks/use-debounced'
import { EmptyState, Page, Pill, Section, StatCards } from '@/components/app/ui'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { bytes, clean, decimal, dt, fmt } from '@/features/telemetry/format'
import { ConsoleLine, LevelPill, PlayerLink, QueryError, TableSection, type Column } from '@/features/telemetry/ui'

export const Route = createFileRoute('/_authenticated/telemetry/archives')({
  component: TelemetryArchives,
})

type Source = 'events' | 'server_logs'
type Month = { source: Source; month: string; rows: number; rawBytes: number; bytes: number; first: string | null; last: string | null; kinds: Record<string, number>; parts: { id: number; part: number; rows: number }[] }
type ArchiveList = { months: Month[]; totals: { parts: number; rows: number; rawBytes: number; bytes: number } }
type Row = { id: number; ts: string; type?: string; subtype?: string | null; citizenid?: string | null; player_name?: string | null; data?: unknown; channel?: string | null; level?: string | null; line?: string | null }
type RowsPage = { items: Row[]; next: { part: number; offset: number } | null }

const SOURCES: Record<Source, string> = { events: 'Événements du jeu', server_logs: 'Console du serveur' }
const monthLabel = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' })
const ratio = (raw: number, packed: number) => (packed ? raw / packed : 0)
const download = (m: Month) => `/api/telemetry/archives/download?source=${m.source}&month=${m.month}`

const eventColumns: Column<Row>[] = [
  { key: 'ts', label: 'Heure', render: (r) => <span className='whitespace-nowrap text-muted-foreground'>{dt(r.ts)}</span>, csv: (r) => dt(r.ts) },
  { key: 'type', label: 'Type', render: (r) => <Pill>{r.subtype ? `${r.type} · ${r.subtype}` : r.type}</Pill>, csv: (r) => [r.type, r.subtype].filter(Boolean).join(':') },
  { key: 'who', label: 'Joueur', render: (r) => (r.citizenid ? <PlayerLink cid={r.citizenid} name={r.player_name ?? null} /> : <span className='text-muted-foreground'>–</span>), csv: (r) => r.player_name ?? r.citizenid ?? '' },
  { key: 'data', label: 'Données', render: (r) => <code className='line-clamp-3 font-mono text-xs break-all text-muted-foreground'>{JSON.stringify(r.data ?? {})}</code>, csv: (r) => JSON.stringify(r.data ?? {}) },
]
const logColumns: Column<Row>[] = [
  { key: 'ts', label: 'Heure', render: (r) => <span className='whitespace-nowrap text-muted-foreground'>{dt(r.ts)}</span>, csv: (r) => dt(r.ts) },
  { key: 'channel', label: 'Canal', render: (r) => <span className='whitespace-nowrap'>{r.channel ?? '?'}</span>, csv: (r) => r.channel ?? '' },
  { key: 'level', label: 'Niveau', render: (r) => <LevelPill level={r.level ?? null} />, csv: (r) => r.level ?? '' },
  { key: 'line', label: 'Message', render: (r) => <ConsoleLine line={r.line ?? ''} />, csv: (r) => clean(r.line) },
]

// One archived month: filters, rows by pages of 200 (read part after part on the server)
function MonthView({ month, onBack }: { month: Month; onBack: () => void }) {
  const [text, setText] = useState('')
  const term = useDebounced(text.trim())
  const [kind, setKind] = useState('')
  const kinds = Object.entries(month.kinds).sort((a, b) => b[1] - a[1])
  const q = useInfiniteQuery({
    queryKey: ['telemetry', 'archives', month.source, month.month, term, kind],
    initialPageParam: null as RowsPage['next'],
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ source: month.source, month: month.month })
      if (term) params.set('q', term)
      if (kind) params.set('kind', kind)
      if (pageParam) {
        params.set('part', String(pageParam.part))
        params.set('offset', String(pageParam.offset))
      }
      return api<RowsPage>(`/telemetry/archives/rows?${params}`, { signal })
    },
    getNextPageParam: (last) => last.next,
  })
  const rows = q.data?.pages.flatMap((p) => p.items)
  return (
    <div className='grid grid-cols-[minmax(0,1fr)] gap-4'>
      <div className='flex flex-wrap items-center gap-2'>
        <Button variant='outline' size='sm' onClick={onBack}><ArrowLeft /> Tous les mois</Button>
        <h2 className='font-display text-xl font-semibold capitalize'>{monthLabel(month.month)}</h2>
        <Pill>{SOURCES[month.source]}</Pill>
        <span className='text-sm text-muted-foreground'>{fmt(month.rows)} lignes · {bytes(month.bytes)}</span>
        <Button asChild variant='outline' size='sm' className='ms-auto'><a href={download(month)} download><Download /> Télécharger le mois</a></Button>
      </div>
      <div className='grid grid-cols-[minmax(0,1fr)] gap-2 sm:grid-cols-[minmax(0,1fr)_16rem]'>
        <label className='relative'>
          <Search className='pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground' aria-hidden />
          <Input value={text} onChange={(e) => setText(e.target.value)} placeholder='Chercher (joueur, citizenid, texte…)' className='ps-9' aria-label='Chercher dans le mois' />
        </label>
        <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label='Type' className='h-9 rounded-md border bg-background px-3 text-sm'>
          <option value=''>Tous les types</option>
          {kinds.map(([k, n]) => <option key={k} value={k}>{k} ({fmt(n)})</option>)}
        </select>
      </div>
      {q.error ? <QueryError error={q.error} /> : (
        <TableSection
          title='Lignes archivées'
          description={rows ? `${fmt(rows.length)} affichée(s)${q.hasNextPage ? ', il y en a d’autres' : ''}` : undefined}
          exportName={`archives-${month.source}-${month.month}`}
          rows={rows}
          columns={month.source === 'events' ? eventColumns : logColumns}
          minWidth='44rem'
          rowKey={(r) => r.id}
          empty='Aucune ligne ne correspond.'
        />
      )}
      {q.hasNextPage && (
        <Button variant='outline' onClick={() => q.fetchNextPage()} disabled={q.isFetchingNextPage} className='justify-self-center'>
          {q.isFetchingNextPage ? 'Lecture…' : 'Charger la suite'}
        </Button>
      )}
    </div>
  )
}

function TelemetryArchives() {
  const q = useQuery({ queryKey: ['telemetry', 'archives'], queryFn: () => api<ArchiveList>('/telemetry/archives') })
  const [open, setOpen] = useState<{ source: Source; month: string } | null>(null)
  const d = q.data
  const current = open && d?.months.find((m) => m.source === open.source && m.month === open.month)
  return (
    <Page
      title='Télémétrie · Archives'
      description='Les logs du jeu et la console plus anciens que leur durée de conservation quittent la base pour des archives compressées (un mois découpé en morceaux). Ils restent consultables et téléchargeables ici, ne sont jamais effacés, et prennent bien moins de place.'
    >
      {q.error ? <QueryError error={q.error} /> : !d ? <Skeleton className='h-96 w-full' /> : current ? (
        <MonthView month={current} onBack={() => setOpen(null)} />
      ) : (
        <div className='grid grid-cols-[minmax(0,1fr)] gap-6'>
          <StatCards items={[
            { label: 'Lignes archivées', value: d.totals.rows, icon: Rows3, tone: 'accent' },
            { label: 'Place prise', value: bytes(d.totals.bytes), icon: FileArchive, tone: 'neutral' },
            { label: 'Sans compression', value: bytes(d.totals.rawBytes), icon: Archive, tone: 'neutral' },
            { label: 'Fois plus petit', value: d.totals.bytes ? `÷ ${decimal(ratio(d.totals.rawBytes, d.totals.bytes), 1)}` : '–', icon: Shrink, tone: 'success', hint: 'hors index' },
          ]} />
          <Section title='Mois archivés' description='Ouvre un mois pour le lire et le filtrer, ou télécharge-le (une ligne JSON par entrée).'>
            {!d.months.length ? (
              <EmptyState icon={Archive} title='Rien d’archivé pour l’instant'>Les événements partent ici après la durée choisie dans les réglages de la télémétrie (6 mois par défaut), la console après 14 jours.</EmptyState>
            ) : (
              <ul className='divide-y'>
                {d.months.map((m) => (
                  <li key={`${m.source}:${m.month}`} className='flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3'>
                    <div className='grid min-w-0 flex-1 gap-0.5'>
                      <span className='font-medium capitalize'>{monthLabel(m.month)}</span>
                      <span className='text-xs text-muted-foreground'>{SOURCES[m.source]} · {fmt(m.rows)} lignes · {m.parts.length} morceau{m.parts.length > 1 ? 'x' : ''}</span>
                    </div>
                    <span className='text-sm tabular-nums text-muted-foreground' title={`${bytes(m.rawBytes)} sans compression`}>{bytes(m.bytes)} <span className='text-xs'>(÷ {decimal(ratio(m.rawBytes, m.bytes), 0)})</span></span>
                    <div className='flex gap-2'>
                      <Button size='sm' onClick={() => setOpen({ source: m.source, month: m.month })}>Ouvrir</Button>
                      <Button asChild size='sm' variant='outline'><a href={download(m)} download aria-label={`Télécharger ${monthLabel(m.month)}`}><Download /></a></Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>
      )}
    </Page>
  )
}
