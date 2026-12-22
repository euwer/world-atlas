import {
  Search,
  X,
  ArrowLeft,
  ArrowUpRight,
  Sun,
  Anchor,
  Castle,
  TreePine,
  Flower2,
  Snowflake,
  Swords,
  Mountain,
  MoonStar,
  Cog,
  FlaskConical,
  Landmark,
  Compass,
  ChevronRight,
  Link2,
  Box,
  BookText,
  type IconNode,
} from 'lucide'

// The rail is drawn as cut metal. Open subpaths cut through the face of each die.
const rotate = 'M25 11 14 22l11 11 1-5-6-6 6-6Z'
const dies: Record<string, string> = {
  search:
    'M10 1a9 9 0 0 1 7.4 14.1l5.2 4.4.4 3.5-3.5-.4-4.4-5.2A9 9 0 1 1 10 1Zm0 3a6 6 0 1 0 0 12 6 6 0 0 0 0-12Z',
  book: 'M5 2h7v10l3-3 3 3V2h4v16H5ZM1 5h2v15h16v2H1Zm13-3h2v5l-1-.8-1 .8Z',
  region: 'M1 6l6-3v15l-6 3Zm7.5-3 7 3v15l-7-3ZM17 6l6-3v15l-6 3ZM10 10l2-2 2 2-2 2Z',
  city: 'M1 22V10L4 5l3 5v12Zm7.5 0V7L12 1l3.5 6v15h-2v-5L12 15l-1.5 2v5ZM17 22V10l3-5 3 5v12ZM11 9l1-2 1 2v3h-2ZM3 12h2v4H3Zm16 0h2v4h-2Z',
  landmark:
    'M1 8V6.8L12 1l11 5.8V8Zm9-2.8L12 3.5l2 1.7L12 7ZM3.5 9.5H7l-.5 2V18h-2.5v-6.5Zm7 0h3L13 18h-2Zm6.5 0h3.5l-.5 2V18h-2.5v-6.5ZM3 19.5h18l2 3H1Z',
  eye: 'M0 12Q12-4 24 12 12 28 0 12Zm3 0q9 11 18 0Q12 1 3 12Zm4.5 0a4.5 4.5 0 1 0 9 0 4.5 4.5 0 0 0-9 0Zm2.75 0L12 9.5l1.75 2.5L12 14.5Z',
  hide: 'M1 2l3 .2 18 18 .4 3.2ZM0 12q2-3 4.5-4.5l1.7 1.7Q5 10 3 12q5.5 6 11 5l2.2 2.2Q7 22 0 12Zm8-7q9-3 16 7l-4.5 4.8-1.7-1.7L21 12Q16 6 10 7Z',
  layers: 'M.5 8 12 2l11.5 6L12 14ZM1 12l2-1 9 4.6 9-4.6 2 1-11 6ZM1 16l2-1 9 4.6 9-4.6 2 1-11 6Z',
  plus: 'M12 2l1.75 1.75v6.5h6.5L22 12l-1.75 1.75h-6.5v6.5L12 22l-1.75-1.75v-6.5h-6.5L2 12l1.75-1.75h6.5v-6.5Z',
  minus: 'M2 12l1.75-1.75h16.5L22 12l-1.75 1.75H3.75Z',
  reset:
    'M2 2h8L7.3 4.7H4.7v2.6L2 10Zm20 0v8l-2.7-2.7V4.7h-2.6L14 2ZM2 22v-8l2.7 2.7v2.6h2.6L10 22Zm20 0h-8l2.7-2.7h2.6v-2.6L22 14ZM8 12l4-4 4 4-4 4Z',
  info: 'M1 12a11 11 0 1 0 22 0 11 11 0 1 0-22 0Zm2 0a9 9 0 1 0 18 0 9 9 0 1 0-18 0Zm6.5-5L12 4.5 14.5 7 12 9.5ZM9 11h4.5v5.5L15 18H9l1.5-1.5v-4Z',
  out: 'M7 4h13v13l-3.2-3.2V9.5L6 20l-3 .8.8-3L14.5 7.2h-4.3Z',
  back: 'M1 12 11 2v6l-4 2.8 13-.5 3 1.7-3 1.7-13-.5 4 2.8v6Z',
}

const icons: Record<string, IconNode> = {
  search: Search,
  close: X,
  back: ArrowLeft,
  out: ArrowUpRight,
  sun: Sun,
  anchor: Anchor,
  castle: Castle,
  tree: TreePine,
  flower: Flower2,
  snow: Snowflake,
  sword: Swords,
  mountain: Mountain,
  moon: MoonStar,
  gear: Cog,
  flask: FlaskConical,
  landmark: Landmark,
  compass: Compass,
  next: ChevronRight,
  link: Link2,
  box: Box,
  read: BookText,
}
export function navIcon(name: string): string {
  if (name === 'left' || name === 'right') {
    const flip = name === 'right' ? ' transform="translate(44 0) scale(-1 1)"' : ''
    return `<svg class="icon" aria-hidden="true" viewBox="0 0 44 44" fill="currentColor">
      <path d="M22 1 43 22 22 43 1 22Z" fill="#050e18" stroke="currentColor" stroke-opacity=".62"/>
      <path d="M13 14 22 5 31 14 22 7ZM13 30 22 39 31 30 22 37Z" opacity=".55"/>
      <path d="${rotate}"${flip}/>
    </svg>`
  }
  if (!Object.hasOwn(dies, name)) return lineIcon(name)
  return `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><path fill-rule="evenodd" d="${dies[name]}"/></svg>`
}

export function icon(name: string): string {
  return Object.hasOwn(icons, name) ? lineIcon(name) : navIcon(name)
}

function lineIcon(name: string) {
  const data = Object.hasOwn(icons, name) ? icons[name] : icons.compass
  return (
    '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">' +
    data
      .map(
        ([tag, props]) =>
          '<' +
          tag +
          ' ' +
          Object.entries(props)
            .map(([k, v]) => k + '="' + v + '"')
            .join(' ') +
          '/>',
      )
      .join('') +
    '</svg>'
  )
}
export function compass() {
  const marks = Array.from(
    { length: 72 },
    (_, i) => `<path d="M50 12v${i % 9 ? (i % 3 ? 2 : 4) : 7}" transform="rotate(${i * 5} 50 50)"/>`,
  ).join('')
  const points = Array.from(
    { length: 8 },
    (_, i) =>
      `<g transform="rotate(${i * 45} 50 50) translate(50 50) scale(${i % 2 ? 0.54 : 1})"><path d="M0 -34 -5 0 0 0Z" fill="#fae1a8"/><path d="M0 -34 5 0 0 0Z" fill="#74563a"/></g>`,
  ).join('')
  return `<svg aria-hidden="true" viewBox="0 -6 100 106" stroke="currentColor" stroke-width=".75" fill="none"><text x="50" y="6" fill="currentColor" stroke="none" font-size="12" text-anchor="middle">N</text><circle cx="50" cy="50" r="40"/><circle cx="50" cy="50" r="32" opacity=".6"/><circle cx="50" cy="50" r="20" opacity=".7"/>${marks}${points}<circle cx="50" cy="50" r="5" fill="#122d35"/><circle cx="50" cy="50" r="2" fill="#ffe4ae"/></svg>`
}
