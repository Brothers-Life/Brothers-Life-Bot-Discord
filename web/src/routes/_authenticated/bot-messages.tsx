import { useEffect, useState } from 'react'
import { Link, createFileRoute } from '@tanstack/react-router'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, ExternalLink, History, Link2, MessageSquareText, Plus, RefreshCw, Search, X } from 'lucide-react'
import { toast } from 'sonner'
import { api, errorMessage } from '@/lib/api'
import type { AnnouncementEmbed, Channel } from '@/lib/types'
import { dateTime } from '@/lib/format'
import { Page, Section, EmptyState, Notice } from '@/components/app/ui'
import { ChannelSelect } from '@/components/app/pickers'
import { ButtonStylePicker, type ButtonStyle } from '@/components/app/color-picker'
import { EmojiField } from '@/components/app/emoji-picker'
import { MarkdownTextarea } from '@/components/app/markdown-toolbar'
import { SaveBar, SeeAlso, useDiscardGuard } from '@/components/app/confirm'
import { MESSAGES_SEE_ALSO, others } from '@/features/navigation/see-also'
import { EMPTY_EMBED, EmbedFields, cleanEmbed } from '@/features/announcements/embed-editor'
import { DiscordPreview } from '@/features/announcements/discord-preview'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'

export const Route = createFileRoute('/_authenticated/bot-messages')({
  component: BotMessagesPage,
})

type Where = { guildId: string; channelId: string; messageId: string }
// source: which embed of the message it is (null: a new one)
type Embed = AnnouncementEmbed & { source: number | null }
// key: place of a button already in the message (null: a new link)
type ButtonDraft = { key: string | null; kind: 'link' | 'action'; label: string; emoji: string | null; url: string | null; style: ButtonStyle | null }
type Menu = { key: string; placeholder: string; options: { value: string; label: string; description: string; emoji: string | null }[] }
type Content = { content: string; embeds: Embed[]; buttons: ButtonDraft[]; menus: Menu[] }
type Message = {
  id: string; channelId: string; guildId: string; channelName: string | null; url: string; createdAt: number; editedAt: number | null; editable: boolean
  attachments: { name: string; url: string }[]; payload: Content; owners: { label: string; url: string }[]
  versions: { id: number; editedAt: number; author: { name: string } | null; payload: Content }[]
}
type Item = { id: string; channelId: string; channelName: string | null; createdAt: number; editedAt: number | null; text: string; color: string | null; embeds: number; buttons: number; attachments: number }
type Listing = { items: Item[]; next: string | null; channels: number; unread: number }
type GuildData = { id: string; name: string; channels: Channel[] }

const plain = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()

function BotMessagesPage() {
  const { data } = useQuery({ queryKey: ['bot-messages', 'servers'], queryFn: () => api<{ guilds: GuildData[] }>('/bot-messages/servers') })
  const [open, setOpen] = useState<Message | null>(null)
  const [link, setLink] = useState('')
  const [dirty, setDirty] = useState(false)
  const { guard, dialog } = useDiscardGuard(dirty)
  const show = (message: Message) => { setDirty(false); setOpen(message) }
  const load = useMutation({
    mutationFn: (target: Where | string) => api<Message>(typeof target === 'string'
      ? `/bot-messages/find?link=${encodeURIComponent(target)}`
      : `/bot-messages/${target.guildId}/${target.channelId}/${target.messageId}`),
    onSuccess: show,
  })
  return (
    <Page title='Messages du bot' description='Retrouve n’importe quel message envoyé par le bot sur les serveurs du réseau et modifie-le : texte, embeds, boutons et menus.'>
      <SeeAlso links={others(MESSAGES_SEE_ALSO, '/bot-messages')}>Ici : corriger un message déjà envoyé, d’où qu’il vienne.</SeeAlso>
      <div className='grid grid-cols-[minmax(0,1fr)] gap-6'>
        <form className='flex flex-wrap items-end gap-2 rounded-xl border bg-card p-4' onSubmit={(e) => { e.preventDefault(); if (link.trim()) void guard(() => load.mutate(link.trim())) }}>
          <div className='grid min-w-full flex-1 gap-1.5 sm:min-w-56'>
            <Label htmlFor='bm-link'>Lien du message</Label>
            <Input id='bm-link' value={link} onChange={(e) => setLink(e.target.value)} placeholder='https://discord.com/channels/…' />
            <p className='text-xs text-muted-foreground'>Sur Discord : clic droit sur le message, puis « Copier le lien du message ».</p>
          </div>
          <Button type='submit' className='sm:mb-5.5' loading={load.isPending && typeof load.variables === 'string'} disabled={!link.trim()}><Link2 /> Ouvrir</Button>
        </form>
        <div className='grid grid-cols-[minmax(0,1fr)] gap-6 xl:grid-cols-[24rem_minmax(0,1fr)] xl:items-start'>
          {data ? <Browser guilds={data.guilds} current={open?.id ?? null} onOpen={(target) => void guard(() => load.mutate(target))} /> : <Skeleton className='h-96 w-full' />}
          {load.isPending ? <Skeleton className='h-96 w-full' />
            : !open ? <EmptyState title='Colle un lien ou choisis un message' icon={MessageSquareText} />
              : <Editor key={`${open.id}-${open.versions[0]?.id ?? 0}`} message={open} onDirty={setDirty} onSaved={show} />}
        </div>
      </div>
      {dialog}
    </Page>
  )
}

// --- Finding a message ------------------------------------------------------------------------

function Browser({ guilds, current, onOpen }: { guilds: GuildData[]; current: string | null; onOpen: (where: Where) => void }) {
  const [guildId, setGuildId] = useState(guilds[0]?.id ?? '')
  const [channelId, setChannelId] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [shown, setShown] = useState(100)
  const list = useInfiniteQuery({
    queryKey: ['bot-messages', 'list', guildId, channelId],
    enabled: Boolean(guildId),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => api<Listing>(`/bot-messages?guildId=${guildId}${channelId ? `&channelId=${channelId}` : ''}${pageParam ? `&before=${pageParam}` : ''}`, { signal }),
    getNextPageParam: (last) => last.next,
    // Reading a whole server asks Discord for every channel: only when asked
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: false,
  })
  const items = list.data?.pages.flatMap((p) => p.items) ?? []
  const wanted = plain(text.trim())
  const found = wanted ? items.filter((i) => plain(`${i.text} ${i.channelName ?? ''}`).includes(wanted)) : items
  const unread = list.data?.pages[0]?.unread ?? 0
  return (
    <Section title='Trouver un message' actions={<Button size='sm' variant='outline' loading={list.isRefetching} onClick={() => list.refetch()}><RefreshCw /> Relire</Button>}>
      <div className='grid gap-3 border-b p-4'>
        <Select value={guildId} onValueChange={(v) => { setGuildId(v); setChannelId(null); setShown(100) }}>
          <SelectTrigger aria-label='Serveur' className='w-full'><SelectValue placeholder='Serveur' /></SelectTrigger>
          <SelectContent>{guilds.map((g) => <SelectItem key={g.id} value={g.id}>{g.name}</SelectItem>)}</SelectContent>
        </Select>
        <ChannelSelect channels={guilds.find((g) => g.id === guildId)?.channels ?? []} value={channelId} onChange={(v) => { setChannelId(v); setShown(100) }} label='Salon' noneLabel='Tous les salons' />
        <div className='relative'>
          <Search className='absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground' aria-hidden />
          <Input className='pl-9' value={text} onChange={(e) => setText(e.target.value)} placeholder='Texte, titre ou salon' aria-label='Chercher dans les messages trouvés' />
        </div>
        <p className='text-xs text-muted-foreground'>
          {channelId ? 'Les messages du salon, du plus récent au plus ancien.' : 'Les 100 derniers messages de chaque salon, hors salons de logs. Choisis un salon pour remonter plus loin.'}
          {unread > 0 && ` ${unread} salon${unread > 1 ? 's' : ''} illisible${unread > 1 ? 's' : ''}.`}
        </p>
      </div>
      {list.error ? <Notice tone='danger' className='m-4'>{errorMessage(list.error)}</Notice> : list.isPending ? <Skeleton className='m-4 h-60' /> : !found.length ? <EmptyState title='Aucun message du bot trouvé' icon={MessageSquareText} /> : (
        <ul className='max-h-[60vh] divide-y overflow-y-auto'>
          {found.slice(0, shown).map((i) => (
            <li key={i.id}>
              <button type='button' onClick={() => onOpen({ guildId, channelId: i.channelId, messageId: i.id })} aria-current={current === i.id ? 'page' : undefined} className='grid w-full grid-cols-[minmax(0,1fr)] gap-0.5 px-4 py-2.5 text-start transition-colors hover:bg-accent/40 aria-[current=page]:bg-primary/10'>
                <span className='flex items-center gap-2 text-sm'>
                  <span className='size-2.5 shrink-0 rounded-full' style={{ background: i.color ?? 'var(--muted-foreground)' }} aria-hidden />
                  <span className='line-clamp-2 min-w-0 [overflow-wrap:anywhere]'>{i.text || (i.attachments ? 'Image ou fichier' : 'Sans texte')}</span>
                </span>
                <span className='truncate text-xs text-muted-foreground'>#{i.channelName ?? 'salon'} · {dateTime(i.createdAt)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {(found.length > shown || list.hasNextPage) && (
        <div className='flex justify-center border-t p-3'>
          {found.length > shown
            ? <Button size='sm' variant='ghost' onClick={() => setShown(shown + 100)}>Afficher la suite ({found.length - shown})</Button>
            : <Button size='sm' variant='ghost' loading={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>Remonter plus loin</Button>}
        </div>
      )}
    </Section>
  )
}

// --- Editing it -------------------------------------------------------------------------------

function Editor({ message, onDirty, onSaved }: { message: Message; onDirty: (dirty: boolean) => void; onSaved: (message: Message) => void }) {
  const qc = useQueryClient()
  const [m, setM] = useState<Content>(message.payload)
  const [tab, setTab] = useState(0)
  const dirty = JSON.stringify(m) !== JSON.stringify(message.payload)
  useEffect(() => { onDirty(dirty) }, [dirty, onDirty])
  const embed = m.embeds[tab]
  const save = useMutation({
    mutationFn: () => api<Message>(`/bot-messages/${message.guildId}/${message.channelId}/${message.id}`, { method: 'PUT', body: { ...m, embeds: m.embeds.map((e) => ({ ...cleanEmbed(e), source: e.source })) } }),
    onSuccess: (next) => { toast.success('Message modifié sur Discord'); qc.invalidateQueries({ queryKey: ['bot-messages', 'list'] }); onSaved(next) },
  })
  const setEmbed = (patch: Partial<AnnouncementEmbed>) => setM((prev) => ({ ...prev, embeds: prev.embeds.map((e, i) => (i === tab ? { ...e, ...patch } : e)) }))
  const moveEmbed = (by: number) => { const embeds = [...m.embeds]; [embeds[tab], embeds[tab + by]] = [embeds[tab + by], embeds[tab]]; setM({ ...m, embeds }); setTab(tab + by) }
  const setButton = (i: number, patch: Partial<ButtonDraft>) => setM((prev) => ({ ...prev, buttons: prev.buttons.map((b, k) => (k === i ? { ...b, ...patch } : b)) }))
  const setMenu = (i: number, patch: Partial<Menu>) => setM((prev) => ({ ...prev, menus: prev.menus.map((x, k) => (k === i ? { ...x, ...patch } : x)) }))

  return (
    <div className='grid grid-cols-[minmax(0,1fr)] gap-6'>
      {message.owners.length > 0 && (
        <Notice tone='warning' title={`Message géré par : ${message.owners.map((o) => o.label).join(', ')}`}>
          <p>Cette partie du bot réécrit son message quand elle se met à jour : ta modification peut alors disparaître. Pour un changement durable, passe par {message.owners.map((o, i) => <span key={o.url}>{i > 0 && ', '}<Link to={o.url} className='text-primary underline'>{o.label}</Link></span>)}.</p>
        </Notice>
      )}
      {!message.editable && <Notice tone='danger' title='Message non modifiable'>Ce type de message ne peut pas être modifié d’ici.</Notice>}
      <Section title={`Message de #${message.channelName ?? 'salon'}`} description={`Envoyé le ${dateTime(message.createdAt)}${message.editedAt ? `, modifié le ${dateTime(message.editedAt)}` : ''}.`} actions={<Button size='sm' variant='outline' asChild><a href={message.url} target='_blank' rel='noreferrer'><ExternalLink /> Voir sur Discord</a></Button>}>
        <fieldset disabled={!message.editable} className='grid min-w-0 gap-5 p-4'>
          <div className='grid gap-1.5'><Label htmlFor='bm-content'>Texte</Label><MarkdownTextarea id='bm-content' rows={3} maxLength={2000} value={m.content} onChange={(e) => setM({ ...m, content: e.target.value })} /></div>

          <div className='grid gap-3 rounded-lg border p-3'>
            <div className='flex flex-wrap items-center gap-1.5' role='tablist' aria-label='Embeds'>
              {m.embeds.map((e, i) => (
                <button key={i} type='button' role='tab' aria-selected={i === tab} onClick={() => setTab(i)} className='flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-sm aria-selected:border-primary aria-selected:bg-primary/10'>
                  <span className='size-2 rounded-full' style={{ background: e.color }} aria-hidden />{e.title ? e.title.slice(0, 18) : `Embed ${i + 1}`}
                </button>
              ))}
              {m.embeds.length < 10 && <Button size='sm' variant='ghost' className='h-8' onClick={() => { setM({ ...m, embeds: [...m.embeds, { ...EMPTY_EMBED, color: '#ff9628', source: null }] }); setTab(m.embeds.length) }}><Plus /> Embed</Button>}
              {embed && (
                <div className='ms-auto flex gap-1'>
                  <Button size='icon' variant='ghost' className='size-8' aria-label='Avancer' disabled={tab === 0} onClick={() => moveEmbed(-1)}><ArrowUp /></Button>
                  <Button size='icon' variant='ghost' className='size-8' aria-label='Reculer' disabled={tab === m.embeds.length - 1} onClick={() => moveEmbed(1)}><ArrowDown /></Button>
                  <Button size='icon' variant='danger-ghost' className='size-8' aria-label='Supprimer cet embed' onClick={() => { setM({ ...m, embeds: m.embeds.filter((_, i) => i !== tab) }); setTab(Math.max(0, tab - 1)) }}><X /></Button>
                </div>
              )}
            </div>
            {embed ? <EmbedFields embed={embed} idPrefix={`bm-${tab}`} disabled={!message.editable} onChange={setEmbed} /> : <p className='text-sm text-muted-foreground'>Aucun embed dans ce message.</p>}
          </div>

          <div className='grid gap-2'>
            <div className='flex items-center justify-between gap-2'><Label>Boutons</Label>{m.buttons.length < 25 && <Button size='sm' variant='ghost' onClick={() => setM({ ...m, buttons: [...m.buttons, { key: null, kind: 'link', label: '', emoji: null, url: 'https://', style: null }] })}><Link2 /> Bouton-lien</Button>}</div>
            {m.buttons.map((b, i) => (
              <div key={b.key ?? `new-${i}`} className='flex flex-wrap items-center gap-2'>
                <EmojiField value={b.emoji} label='Émoji du bouton' placeholder='🔗' onChange={(v) => setButton(i, { emoji: v || null })} />
                <Input className='min-w-40 flex-1' aria-label='Texte du bouton' maxLength={80} value={b.label} onChange={(e) => setButton(i, { label: e.target.value })} />
                {b.kind === 'link'
                  ? <><Input className='min-w-48 flex-[1.5]' aria-label='Lien' value={b.url ?? ''} onChange={(e) => setButton(i, { url: e.target.value })} /><Button size='icon' variant='danger-ghost' aria-label='Retirer le bouton' onClick={() => setM({ ...m, buttons: m.buttons.filter((_, k) => k !== i) })}><X /></Button></>
                  : <ButtonStylePicker value={b.style ?? 'secondary'} onChange={(style) => setButton(i, { style })} />}
              </div>
            ))}
            {m.buttons.some((b) => b.kind === 'action') && <p className='text-xs text-muted-foreground'>Les boutons colorés déclenchent une action du bot : leur texte se change, leur action non.</p>}
          </div>

          {m.menus.map((menu, i) => (
            <div key={menu.key} className='grid gap-2 rounded-lg border p-3'>
              <Label htmlFor={`bm-menu-${i}`}>Menu déroulant</Label>
              <Input id={`bm-menu-${i}`} maxLength={150} value={menu.placeholder} placeholder='Texte du menu fermé' onChange={(e) => setMenu(i, { placeholder: e.target.value })} />
              {menu.options.map((o, k) => {
                const setOption = (patch: Partial<typeof o>) => setMenu(i, { options: menu.options.map((x, n) => (n === k ? { ...x, ...patch } : x)) })
                return (
                  <div key={o.value} className='flex flex-wrap items-center gap-2'>
                    <EmojiField value={o.emoji} label='Émoji du choix' onChange={(v) => setOption({ emoji: v || null })} />
                    <Input className='min-w-40 flex-1' aria-label='Texte du choix' maxLength={100} value={o.label} onChange={(e) => setOption({ label: e.target.value })} />
                    <Input className='min-w-48 flex-[1.5]' aria-label='Description du choix' maxLength={100} value={o.description} placeholder='Description' onChange={(e) => setOption({ description: e.target.value })} />
                  </div>
                )
              })}
            </div>
          ))}
          {message.attachments.length > 0 && <p className='text-xs text-muted-foreground'>Fichiers joints, gardés tels quels : {message.attachments.map((a) => a.name).join(', ')}.</p>}
        </fieldset>
      </Section>

      <Section title='Aperçu' description={m.embeds.length > 1 ? `Embed ${tab + 1} sur ${m.embeds.length}.` : undefined}>
        <div className='p-4'><DiscordPreview content={m.content} embed={embed ?? { ...EMPTY_EMBED, enabled: false }} roles={new Map()} extras={{ buttons: m.buttons.map((b) => ({ label: b.label, url: b.url ?? '', emoji: b.emoji })) }} /></div>
      </Section>

      {message.versions.length > 0 && (
        <Section title='Versions précédentes' description='Le message avant chaque modification faite d’ici (10 gardées).'>
          <ul className='divide-y'>
            {message.versions.map((v) => (
              <li key={v.id} className='flex flex-wrap items-center gap-3 px-4 py-2.5 text-sm'>
                <History className='size-4 text-muted-foreground' aria-hidden />
                <span className='min-w-40 flex-1'>Avant la modification du {dateTime(v.editedAt)}{v.author ? ` par ${v.author.name}` : ''}</span>
                {/* Its embeds are not places in the message as it is now */}
                <Button size='sm' variant='outline' disabled={!message.editable} onClick={() => { setM({ ...v.payload, embeds: v.payload.embeds.map((e) => ({ ...e, source: null })), buttons: restoreButtons(v.payload.buttons, message.payload.buttons), menus: v.payload.menus.filter((x) => message.payload.menus.some((y) => y.key === x.key)) }); setTab(0); toast.info('Version chargée : enregistre pour la remettre sur Discord') }}>Reprendre</Button>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <SaveBar dirty={dirty} saving={save.isPending} saveLabel='Modifier sur Discord' onCancel={() => { setM(message.payload); setTab(0) }} onSave={() => save.mutate()} />
    </div>
  )
}

// Buttons of an older version, matched with the ones there now: a link taken away since comes back as a new one
function restoreButtons(before: ButtonDraft[], now: ButtonDraft[]): ButtonDraft[] {
  const free = [...now]
  const restored = before.flatMap((b): ButtonDraft[] => {
    const at = free.findIndex((x) => x.kind === b.kind && (b.kind === 'link' ? x.url === b.url : x.key === b.key))
    if (at >= 0) return [{ ...b, key: free.splice(at, 1)[0].key }]
    return b.kind === 'link' ? [{ ...b, key: null }] : []
  })
  return [...restored, ...free.filter((b) => b.kind === 'action')]
}
