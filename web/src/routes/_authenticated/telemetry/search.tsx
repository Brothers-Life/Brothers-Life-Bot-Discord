import { useState } from 'react'
import { createFileRoute, Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Search } from 'lucide-react'
import { api } from '@/lib/api'
import { useDebounced } from '@/hooks/use-debounced'
import { cn } from '@/lib/utils'
import { useMe } from '@/hooks/use-me'
import { EmptyState, Page, Pill, Section, UserAvatar } from '@/components/app/ui'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { clean, dt } from '@/features/telemetry/format'
import { sourceLabel, summarize } from '@/features/telemetry/labels'
import type { SearchView } from '@/features/telemetry/types'
import { Highlight, LevelPill, PartialSearch, PlayerLink, QueryError, Segmented, TableSection } from '@/features/telemetry/ui'

export const Route = createFileRoute('/_authenticated/telemetry/search')({
  validateSearch: (search: Record<string, unknown>): { q?: string } => ({ q: typeof search.q === 'string' ? search.q.slice(0, 100) : undefined }),
  component: TelemetrySearch,
})

const RANGES = [{ value: 1, label: '24 h' }, { value: 7, label: '7 j' }, { value: 30, label: '30 j' }]

// One request per part: the players show at once, the logs when they are read
function usePart(part: 'players' | 'events' | 'console', term: string, days: number, enabled = true) {
  return useQuery({
    queryKey: ['telemetry', 'search', part, term, part === 'players' ? null : days],
    queryFn: ({ signal }) => api<SearchView>(`/telemetry/search?q=${encodeURIComponent(term)}&days=${days}&part=${part}`, { signal }),
    enabled: enabled && term.length >= 2,
    placeholderData: (prev) => prev,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  })
}

const count = (label: string, rows: unknown[] | undefined) => (rows ? `${label} (${rows.length})` : `${label} · recherche…`)

function TelemetrySearch() {
  const { can } = useMe()
  const initial = Route.useSearch().q ?? ''
  const [text, setText] = useState(initial)
  const [days, setDays] = useState(7)
  const term = useDebounced(text.trim())
  const ready = term.length >= 2
  const withLogs = can('telemetry.logs')
  const players = usePart('players', term, days)
  const events = usePart('events', term, days)
  const lines = usePart('console', term, days, withLogs)
  const old = (q: { isPlaceholderData: boolean }) => cn('transition-opacity', q.isPlaceholderData && 'opacity-60')
  return (
    <Page title='Télémétrie · Recherche' description='Cherche un nom, un citizenid, une plaque, un mot : dans les joueurs, les journaux du jeu, le chat et la console.'>
      <div className='flex flex-wrap items-center gap-3'>
        <div className='relative w-full sm:w-96'>
          <Search className='pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground' aria-hidden />
          <Input value={text} onChange={(e) => setText(e.target.value)} placeholder='Au moins 2 caractères…' aria-label='Chercher' className='ps-8' autoFocus maxLength={100} />
        </div>
        <Segmented label='Période' value={days} options={RANGES} onChange={setDays} />
      </div>
      {!ready ? <EmptyState title='Que cherches-tu ?' icon={Search}>Tape au moins 2 caractères.</EmptyState>
        : (
            <div className='grid grid-cols-[minmax(0,1fr)] gap-6'>
              {players.error ? <QueryError error={players.error} /> : <Section title={count('Joueurs', players.data?.players)} className={old(players)}>
                {!players.data ? <Skeleton className='m-4 h-16' /> : !players.data.players.length ? <EmptyState title='Aucun joueur.' /> : (
                  <ul className='grid grid-cols-[minmax(0,1fr)] gap-2 p-4 sm:grid-cols-2 lg:grid-cols-3'>
                    {players.data.players.map((p) => (
                      <li key={p.citizenid}>
                        <Link to='/telemetry/players/$cid' params={{ cid: p.citizenid }} className='flex items-center gap-3 rounded-md border p-3 hover:border-primary/50 hover:bg-accent/30'>
                          <UserAvatar name={p.name || p.citizenid} />
                          <div className='min-w-0'>
                            <div className='truncate font-medium'><Highlight text={p.name || p.citizenid} term={term} /></div>
                            <div className='truncate text-xs text-muted-foreground'><Highlight text={p.citizenid} term={term} /> · {p.job || 'sans métier'}{p.online ? ' · en ligne' : ''}</div>
                          </div>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </Section>}
              <PartialSearch covered={events.data?.covered.events} />
              {events.error ? <QueryError error={events.error} /> : <TableSection
                title={count('Journaux du jeu', events.data?.events)} className={old(events)} exportName='recherche-journaux' rows={events.data?.events} minWidth='44rem' maxHeight='32rem' empty='Rien dans les journaux.'
                columns={[
                  { key: 'ts', label: 'Heure', render: (e) => <span className='whitespace-nowrap text-muted-foreground'>{dt(e.ts)}</span>, csv: (e) => dt(e.ts) },
                  { key: 'src', label: 'Source', render: (e) => <Pill>{sourceLabel(e.type, e.subtype)}</Pill>, csv: (e) => sourceLabel(e.type, e.subtype) },
                  { key: 'who', label: 'Joueur', render: (e) => (e.citizenid || e.player_name ? <PlayerLink cid={e.citizenid} name={e.player_name} /> : '–'), csv: (e) => e.player_name ?? e.citizenid },
                  { key: 'data', label: 'Détails', render: (e) => <span className='text-xs break-words'><Highlight text={summarize(e.data, 6)} term={term} /></span>, csv: (e) => summarize(e.data, 20) },
                ]}
              />}
              {withLogs && (lines.error ? <QueryError error={lines.error} /> : (
                <>
                  <PartialSearch covered={lines.data?.covered.chat ?? lines.data?.covered.logs} />
                  <TableSection
                    title={count('Chat', lines.data?.chat)} className={old(lines)} exportName='recherche-chat' rows={lines.data?.chat} minWidth='36rem' maxHeight='28rem' empty='Rien dans le chat.'
                    columns={[
                      { key: 'ts', label: 'Heure', render: (c) => <span className='whitespace-nowrap text-muted-foreground'>{dt(c.ts)}</span>, csv: (c) => dt(c.ts) },
                      { key: 'who', label: 'Joueur', render: (c) => <PlayerLink cid={c.citizenid} name={c.player_name} />, csv: (c) => c.player_name ?? c.citizenid },
                      { key: 'type', label: 'Type', render: (c) => <Pill tone={c.subtype === 'command' ? 'accent' : 'neutral'}>{c.subtype === 'command' ? 'commande' : 'chat'}</Pill>, csv: (c) => c.subtype },
                      { key: 'msg', label: 'Message', render: (c) => <span className='break-words'><Highlight text={clean(c.message)} term={term} /></span>, csv: (c) => clean(c.message) },
                    ]}
                  />
                  <TableSection
                    title={count('Console', lines.data?.logs)} className={old(lines)} exportName='recherche-console' rows={lines.data?.logs} minWidth='40rem' maxHeight='28rem' empty='Rien dans la console.'
                    columns={[
                      { key: 'ts', label: 'Heure', render: (l) => <span className='whitespace-nowrap text-muted-foreground'>{dt(l.ts)}</span>, csv: (l) => dt(l.ts) },
                      { key: 'channel', label: 'Canal', render: (l) => l.channel ?? '?', csv: (l) => l.channel },
                      { key: 'level', label: 'Niveau', render: (l) => <LevelPill level={l.level} />, csv: (l) => l.level },
                      { key: 'line', label: 'Message', render: (l) => <span className='font-mono text-xs break-all'><Highlight text={clean(l.line)} term={term} /></span>, csv: (l) => clean(l.line) },
                    ]}
                  />
                </>
              ))}
            </div>
          )}
    </Page>
  )
}
