import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Search } from 'lucide-react'
import { api } from '@/lib/api'
import { useDebounced } from '@/hooks/use-debounced'
import type { AuditEntry } from '@/lib/types'
import { ago } from '@/lib/format'
import { cn } from '@/lib/utils'
import { UserPicker } from '@/components/app/user-picker'
import { Page, Pill, Section, UserAvatar } from '@/components/app/ui'
import { AuditList } from '@/features/audit/audit-list'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

import { SeeAlso } from '@/components/app/confirm'
import { HISTORY_SEE_ALSO, others } from '@/features/navigation/see-also'

export const Route = createFileRoute('/_authenticated/audit')({
  component: AuditPage,
})

type Summary = {
  days: number
  total: number
  actors: { actorId: string; name: string | null; count: number; last: number }[]
  categories: { category: string; label: string; count: number }[]
  all: { key: string; label: string }[]
}

const SOURCES = [
  { value: 'all', label: 'Toutes les origines' },
  { value: 'panel', label: 'Depuis le panel' },
  { value: 'bot', label: 'Depuis Discord (commandes)' },
  { value: 'native', label: 'Fait à la main sur Discord' },
  { value: 'system', label: 'Automatique (bot)' },
]
const PERIODS = [{ value: '1', label: '24 h' }, { value: '7', label: '7 jours' }, { value: '30', label: '30 jours' }, { value: '365', label: '1 an' }]
const PAGE = 50

function AuditPage() {
  const [category, setCategory] = useState('all')
  const [source, setSource] = useState('all')
  const [days, setDays] = useState('7')
  const [actorId, setActorId] = useState('')
  const [text, setText] = useState('')
  const search = useDebounced(text.trim())
  const actorFilter = /^\d{17,20}$/.test(actorId.trim()) ? actorId.trim() : ''

  const summary = useQuery({
    queryKey: ['audit-summary', days, actorFilter],
    queryFn: () => api<Summary>(`/audit/summary?days=${days}${actorFilter ? `&actorId=${actorFilter}` : ''}`),
    placeholderData: (prev) => prev,
  })
  const query = useInfiniteQuery({
    queryKey: ['audit', category, source, days, actorFilter, search],
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ limit: String(PAGE), from: String(Date.now() - Number(days) * 86_400_000) })
      if (category !== 'all') params.set('action', category)
      if (source !== 'all') params.set('source', source)
      if (actorFilter) params.set('actorId', actorFilter)
      if (search) params.set('search', search)
      if (pageParam) params.set('before', String(pageParam))
      return api<AuditEntry[]>(`/audit?${params}`, { signal })
    },
    placeholderData: (prev) => prev,
    getNextPageParam: (last) => (last.length === PAGE ? last.at(-1)?.id : undefined),
  })
  const entries = query.data?.pages.flat() ?? []
  const s = summary.data
  const period = PERIODS.find((p) => p.value === days)?.label ?? ''

  return (
    <Page title='Actions du staff' description='Tout ce que le staff a fait avec le bot et le panel (sanctions, réglages, rangs…), du plus récent au plus ancien. Clique une action pour voir tout son détail.'>
      <SeeAlso links={others(HISTORY_SEE_ALSO, '/audit')}>Ici : qui a fait quoi, via le bot ou le panel. Les actions faites en jeu sont dans Télémétrie · Suivi staff.</SeeAlso>
      <Section
        title={`Qui a fait quoi · ${period}`}
        description={s ? `${s.total.toLocaleString('fr-FR')} action${s.total > 1 ? 's' : ''}. Clique un membre ou un type pour filtrer la liste.` : undefined}
        actions={
          <Select value={days} onValueChange={setDays}>
            <SelectTrigger className='w-32' aria-label='Période'><SelectValue /></SelectTrigger>
            <SelectContent>{PERIODS.map((p) => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}</SelectContent>
          </Select>
        }
      >
        <div className='grid grid-cols-[minmax(0,1fr)] gap-4 p-4 lg:grid-cols-2'>
          <div className='grid content-start gap-1'>
            <h3 className='text-xs font-medium text-muted-foreground'>Par membre</h3>
            {s?.actors.map((a) => (
              <button
                key={a.actorId} type='button' onClick={() => setActorId(actorFilter === a.actorId ? '' : a.actorId)}
                className={cn('flex items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm hover:bg-accent/40', actorFilter === a.actorId && 'bg-primary/10')}
              >
                <UserAvatar name={a.name ?? a.actorId} className='size-6 text-[10px]' />
                <span className='min-w-0 flex-1 truncate'>{a.name ?? a.actorId}</span>
                <span className='text-xs text-muted-foreground'>{ago(a.last)}</span>
                <b className='w-12 text-end tabular-nums'>{a.count.toLocaleString('fr-FR')}</b>
              </button>
            ))}
            {s && !s.actors.length && <p className='px-2 text-sm text-muted-foreground'>Aucune action d’un membre sur cette période.</p>}
          </div>
          <div className='grid content-start gap-1'>
            <h3 className='text-xs font-medium text-muted-foreground'>Par type d’action</h3>
            <div className='flex flex-wrap gap-1.5'>
              {s?.categories.map((c) => (
                <button key={c.category} type='button' onClick={() => setCategory(category === c.category ? 'all' : c.category)}>
                  <Pill tone={category === c.category ? 'accent' : 'neutral'}>{c.label} · {c.count.toLocaleString('fr-FR')}</Pill>
                </button>
              ))}
              {s && !s.categories.length && <p className='px-2 text-sm text-muted-foreground'>Rien sur cette période.</p>}
            </div>
          </div>
        </div>
      </Section>
      <Section
        title={`${entries.length}${query.hasNextPage ? '+' : ''} action${entries.length > 1 ? 's' : ''}`}
        actions={
          <div className='flex w-full flex-wrap gap-2 sm:w-auto'>
            <div className='relative w-full sm:w-52'>
              <Search className='pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground' aria-hidden />
              <Input value={text} onChange={(e) => setText(e.target.value)} maxLength={100} placeholder='Nom, raison, identifiant…' aria-label='Chercher dans les actions' className='ps-8' />
            </div>
            <Select value={category} onValueChange={setCategory}>
              <SelectTrigger className='w-full sm:w-48' aria-label='Type d’action'><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value='all'>Toutes les actions</SelectItem>
                {(s?.all ?? []).map((c) => <SelectItem key={c.key} value={c.key}>{c.label}</SelectItem>)}
                {category !== 'all' && !s?.all.some((c) => c.key === category) && <SelectItem value={category}>{category}</SelectItem>}
              </SelectContent>
            </Select>
            <Select value={source} onValueChange={setSource}>
              <SelectTrigger className='w-full sm:w-52' aria-label='Origine'><SelectValue /></SelectTrigger>
              <SelectContent>{SOURCES.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
            </Select>
            <UserPicker value={actorFilter} onChange={setActorId} placeholder='Filtrer par auteur' className='w-full sm:w-64' />
          </div>
        }
      >
        <div className={cn('transition-opacity', query.isPlaceholderData && 'opacity-60')}><AuditList entries={entries} /></div>
        {query.hasNextPage && (
          <div className='border-t p-3 text-center'>
            <Button variant='outline' size='sm' onClick={() => query.fetchNextPage()} disabled={query.isFetchingNextPage}>
              {query.isFetchingNextPage ? 'Chargement…' : 'Voir les actions plus anciennes'}
            </Button>
          </div>
        )}
      </Section>
    </Page>
  )
}
