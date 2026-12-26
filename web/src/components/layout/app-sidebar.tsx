import { useCallback, useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from '@tanstack/react-router'
import { ChevronRight, Search, Star } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useLayout } from '@/context/layout-provider'
import { useMe } from '@/hooks/use-me'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from '@/components/ui/sidebar'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { BrandMark } from '@/components/app/brand-mark'
import { homeEntry, isActive, pagesOf, spaceOf, visibleSpaces, type NavEntry, type NavSpace } from './nav'
import { NavUser } from './nav-user'

// Small per-browser preferences (favorites, folded groups): never required, so storage errors are ignored
function useStored<T>(key: string, fallback: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key)
      return raw ? (JSON.parse(raw) as T) : fallback
    }
    catch {
      return fallback
    }
  })
  const update = useCallback((next: T) => {
    setValue(next)
    try {
      localStorage.setItem(key, JSON.stringify(next))
    }
    catch {
      // private window: kept for this visit only
    }
  }, [key])
  return [value, update] as const
}

export function AppSidebar() {
  const { collapsible, variant } = useLayout()
  const { can } = useMe()
  const { setOpenMobile, state, isMobile } = useSidebar()
  const pathname = useLocation({ select: (l) => l.pathname })
  const [favorites, setFavorites] = useStored<string[]>('nav.favorites', [])
  // Groups folded or unfolded by hand, by "space:group" (the group of the current page is always open)
  const [groups, setGroups] = useStored<Record<string, boolean>>('nav.groups', {})
  const [recent, setRecent] = useStored<string[]>('nav.recent', [])
  const [searching, setSearching] = useState(false)
  const iconsOnly = state === 'collapsed' && !isMobile

  const spaces = visibleSpaces(can)
  const all = spaces.flatMap(pagesOf)
  const space = spaceOf(spaces, pathname)
  const page = all.find((item) => isActive(item.url, pathname, item.exact))?.url
  const recentItems = recent.filter((url) => !favorites.includes(url)).map((url) => all.find((item) => item.url === url)).filter(Boolean).slice(0, 5) as NavEntry[]
  const favoriteItems = favorites.map((url) => all.find((item) => item.url === url)).filter(Boolean) as NavEntry[]
  const toggleFavorite = (url: string) => setFavorites(favorites.includes(url) ? favorites.filter((u) => u !== url) : [...favorites, url])

  // The last pages opened, offered again on the home page
  useEffect(() => {
    if (page && recent[0] !== page) setRecent([page, ...recent.filter((url) => url !== page)].slice(0, 10))
  }, [page, recent, setRecent])

  // Ctrl+K (or Cmd+K) opens the quick search from anywhere
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setSearching((open) => !open)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  const entry = (item: NavEntry, { favorite = false } = {}) => (
    <SidebarMenuItem key={`${favorite ? 'fav-' : ''}${item.url}`}>
      <SidebarMenuButton asChild isActive={isActive(item.url, pathname, item.exact)} tooltip={item.title}>
        <Link to={item.url} onClick={() => setOpenMobile(false)}>
          <item.icon />
          {/* Outside its group, a name such as “Direct” says nothing: the full one is kept there */}
          <span>{favorite && item.title.includes('·') ? item.title : item.short ?? item.title}</span>
        </Link>
      </SidebarMenuButton>
      {item.url !== '/' && (
        <SidebarMenuAction
          showOnHover={!favorites.includes(item.url)}
          onClick={() => toggleFavorite(item.url)}
          aria-label={favorites.includes(item.url) ? `Retirer ${item.title} des favoris` : `Ajouter ${item.title} aux favoris`}
          aria-pressed={favorites.includes(item.url)}
        >
          <Star className={cn(favorites.includes(item.url) && 'fill-primary text-primary')} />
        </SidebarMenuAction>
      )}
    </SidebarMenuItem>
  )

  return (
    <>
      <Sidebar collapsible={collapsible} variant={variant}>
        <SidebarHeader>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton size='lg' asChild className='hover:bg-transparent'>
                <Link to='/' onClick={() => setOpenMobile(false)}>
                  <BrandMark className='!size-9 shrink-0' />
                  <div className='grid leading-tight'>
                    <span className='truncate font-display text-base font-bold tracking-[0.08em] uppercase'>Brothers Life</span>
                    <span className='truncate text-[0.65rem] font-display tracking-[0.22em] text-primary uppercase dark:text-brand'>Panel du réseau</span>
                  </div>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton onClick={() => { setOpenMobile(false); setSearching(true) }} tooltip='Rechercher (Ctrl K)' className='border bg-sidebar-accent/40 text-muted-foreground'>
                <Search />
                <span className='flex-1 truncate'>Rechercher…</span>
                <kbd className='rounded border bg-background px-1.5 font-mono text-[10px] group-data-[collapsible=icon]:hidden'>Ctrl K</kbd>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarHeader>

        {/* Icons only: the pages of a long space must stay reachable */}
        <SidebarContent className='group-data-[collapsible=icon]:overflow-y-auto no-scrollbar'>
          <SidebarGroup className='pb-0'>
            <nav aria-label='Espaces' className='grid grid-cols-4 gap-1 group-data-[collapsible=icon]:grid-cols-1'>
              {[{ id: 'home', title: homeEntry.title, icon: homeEntry.icon, tagline: 'Les raccourcis et l’état du bot' }, ...spaces].map((s) => {
                const current = s.id === 'home' ? !space : space?.id === s.id
                const className = 'grid justify-items-center gap-1 rounded-md px-0.5 py-2 text-[0.68rem] leading-none text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-current:bg-primary/12 data-current:font-medium data-current:text-foreground data-current:[&>svg]:text-primary dark:data-current:[&>svg]:text-brand'
                const content = <><s.icon className='size-4.5' aria-hidden /><span className='max-w-full truncate group-data-[collapsible=icon]:sr-only'>{s.title}</span></>
                return s.id === 'home'
                  ? <Link key={s.id} to='/' title={s.tagline} data-current={current || undefined} className={className} onClick={() => setOpenMobile(false)}>{content}</Link>
                  // The menu stays open on a phone: the pages of the space show right under
                  : <Link key={s.id} to='/space/$id' params={{ id: s.id }} title={`${s.title} : ${s.tagline}`} data-current={current || undefined} className={className}>{content}</Link>
              })}
            </nav>
          </SidebarGroup>

          {space?.groups.map((group) => {
            const key = `${space.id}:${group.title}`
            const current = group.items.some((item) => isActive(item.url, pathname, item.exact))
            // The group of the current page is always open; icons-only mode shows everything
            const open = iconsOnly || current || (groups[key] ?? !group.folded)
            return (
              <Collapsible key={key} open={open} onOpenChange={(next) => setGroups({ ...groups, [key]: next })}>
                <SidebarGroup className='py-0.5'>
                  <SidebarGroupLabel asChild className='font-display text-[0.62rem] font-semibold tracking-[0.24em] text-primary uppercase hover:bg-sidebar-accent/60 dark:text-brand/75'>
                    <CollapsibleTrigger disabled={current} aria-label={`${open ? 'Replier' : 'Déplier'} ${group.title}`}>
                      {group.title}
                      {!open && <span className='ms-1.5 rounded-full bg-sidebar-accent px-1.5 text-[0.6rem] tracking-normal text-muted-foreground tabular-nums'>{group.items.length}</span>}
                      <ChevronRight className={cn('ms-auto transition-transform', open && 'rotate-90', current && 'opacity-40')} />
                    </CollapsibleTrigger>
                  </SidebarGroupLabel>
                  <CollapsibleContent>
                    <SidebarGroupContent>
                      <SidebarMenu>{group.items.map((item) => entry(item))}</SidebarMenu>
                    </SidebarGroupContent>
                  </CollapsibleContent>
                </SidebarGroup>
              </Collapsible>
            )
          })}

          {favoriteItems.length > 0 && (
            <SidebarGroup>
              <SidebarGroupLabel className='font-display text-[0.62rem] font-semibold tracking-[0.24em] text-primary uppercase dark:text-brand/75'>Favoris</SidebarGroupLabel>
              <SidebarMenu>{favoriteItems.map((item) => entry(item, { favorite: true }))}</SidebarMenu>
            </SidebarGroup>
          )}

          {!space && recentItems.length > 0 && (
            <SidebarGroup>
              <SidebarGroupLabel className='font-display text-[0.62rem] font-semibold tracking-[0.24em] text-primary uppercase dark:text-brand/75'>Récents</SidebarGroupLabel>
              <SidebarMenu>{recentItems.map((item) => entry(item, { favorite: true }))}</SidebarMenu>
            </SidebarGroup>
          )}
          {!space && !favoriteItems.length && !iconsOnly && <p className='px-4 py-2 text-xs text-muted-foreground'>Choisis un espace au-dessus. L’étoile à côté d’une page la garde ici.</p>}
        </SidebarContent>
        <SidebarFooter>
          <NavUser />
        </SidebarFooter>
        <SidebarRail />
      </Sidebar>
      {/* Outside the sidebar: on a phone its content only exists while the menu is open, and Ctrl+K must work anyway */}
      <QuickSearch open={searching} onOpenChange={setSearching} spaces={spaces} favorites={favoriteItems} />
    </>
  )
}

const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

// Every word typed must really be there (the default fuzzy match answers almost anything once descriptions are
// searched); a match in the name comes before one in the other words, then in the description
function match(value: string, search: string, keywords: string[] = []) {
  const words = plain(search).split(/\s+/).filter(Boolean)
  const has = (text: string) => words.every((word) => plain(text).includes(word))
  const [others = '', about = ''] = keywords
  return has(value) ? 1 : has(`${value} ${others}`) ? 0.6 : has(`${value} ${others} ${about}`) ? 0.3 : 0
}

function QuickSearch({ open, onOpenChange, spaces, favorites }: { open: boolean; onOpenChange: (open: boolean) => void; spaces: NavSpace[]; favorites: NavEntry[] }) {
  const navigate = useNavigate()
  const { setOpenMobile } = useSidebar()
  const go = (url: string) => {
    onOpenChange(false)
    setOpenMobile(false)
    navigate({ to: url })
  }
  const item = (entry: NavEntry, prefix = '') => (
    <CommandItem key={`${prefix}${entry.url}`} value={`${prefix}${entry.title}`} keywords={[entry.keywords ?? '', entry.about ?? '']} onSelect={() => go(entry.url)}>
      <entry.icon />
      <span className='grid min-w-0'><span className='truncate'>{entry.title}</span>{entry.about && <span className='truncate text-xs text-muted-foreground'>{entry.about}</span>}</span>
    </CommandItem>
  )
  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} title='Aller à une page' description='Tape le nom d’une page ou ce que tu cherches à faire'>
      <Command filter={match} className='bg-transparent **:data-[slot=command-input-wrapper]:h-12'>
        <CommandInput placeholder='Aller à… (musique, captcha…)' />
        <CommandList>
          <CommandEmpty>Aucune page ne correspond.</CommandEmpty>
          {favorites.length > 0 && <CommandGroup heading='Favoris'>{favorites.map((entry) => item(entry, 'favori '))}</CommandGroup>}
          <CommandGroup heading='Général'>{item(homeEntry)}</CommandGroup>
          {spaces.map((space) => <CommandGroup key={space.id} heading={space.title}>{pagesOf(space).map((entry) => item(entry))}</CommandGroup>)}
        </CommandList>
      </Command>
    </CommandDialog>
  )
}
