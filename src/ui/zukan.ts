import { COUNTRIES, REGION_NAMES, type WorldRegion } from '../data/countries';
import { PREFS, PREF_REGIONS } from '../data/prefs';
import { BASIC_SYMBOLS } from '../data/symbols-basic';
import { SYMBOLS, SYMBOL_CATEGORIES } from '../data/symbols';
import type { Figure } from '../core/quiz';
import { h, homeButton, withRuby } from './dom';
import { REGION_COLORS, figure, prefMap } from './figure';
import { T } from './text';

export type ZukanKind = keyof typeof T.zukan;
export const isZukanKind = (v: string | undefined): v is ZukanKind => v === 'symbols' || v === 'prefs' || v === 'flags';

/** 図鑑にならべる 1 まい */
interface Entry {
  figure: Figure;
  /** 都道府県の番号 (日本地図と結びつける) */
  pref?: number;
  name: string;
  kana?: string;
  /** しぼりこみに使うグループ (分類・地方・地域) */
  group: string;
  note?: string;
}

const FLAG_REGIONS: WorldRegion[] = ['asia', 'europe', 'africa', 'americas', 'oceania', 'other'];
const basicLabel = new Map(BASIC_SYMBOLS.map((b) => [b.id, b]));

function entries(kind: ZukanKind): { groups: string[]; list: Entry[] } {
  if (kind === 'symbols') {
    return {
      groups: [...SYMBOL_CATEGORIES],
      list: SYMBOLS.map((s) => ({ figure: { kind: 'symbol', id: s.id }, name: s.name, kana: s.kana, group: s.category, note: basicLabel.get(s.id)?.explain ?? s.trivia })),
    };
  }
  if (kind === 'prefs') {
    return {
      groups: [...PREF_REGIONS],
      list: PREFS.map((p) => ({ figure: { kind: 'pref', id: p.id }, pref: p.id, name: p.name, kana: p.kana, group: p.region, note: `${T.zukanCapital}${p.capital}。${p.hint}` })),
    };
  }
  return {
    groups: FLAG_REGIONS.map((r) => REGION_NAMES[r]),
    // 地域の中では、国連に加盟している国を先にならべる
    list: FLAG_REGIONS.flatMap((r) =>
      COUNTRIES.filter((c) => c.region === r)
        .sort((a, b) => Number(b.un) - Number(a.un))
        .map((c): Entry => ({ figure: { kind: 'flag', code: c.code }, name: c.name, group: REGION_NAMES[r] })),
    ),
  };
}

/** 図鑑。地図記号・都道府県の形・国旗を、名前といっしょに一覧する。分類でしぼりこめる */
export function renderZukan(root: HTMLElement, kind: ZukanKind): void {
  const { groups, list } = entries(kind);
  let active: string | null = null;

  const grid = h('ul', { class: `zukan-grid zukan-${kind}` });
  const count = h('span', { class: 'bar-meta' });
  const chips = h('div', { class: 'zukan-chips', role: 'group', 'aria-label': T.zukanTitle });
  // 都道府県ずかんでは、上に日本地図全体を出す。県を押すと、その県のカードへ移る
  const map = kind === 'prefs' ? prefMap() : null;
  if (map) {
    const pick = (target: EventTarget | null) => {
      const path = (target as Element | null)?.closest?.('[data-pref]');
      if (!path) return;
      const id = Number(path.getAttribute('data-pref'));
      if (active !== null && active !== path.getAttribute('data-region')) active = null;
      paint();
      const item = grid.querySelector<HTMLElement>(`[data-pref="${id}"]`);
      if (!item) return;
      item.scrollIntoView({ behavior: 'smooth', block: 'center' });
      item.classList.remove('is-picked');
      void item.offsetWidth; // 同じ県をもう一度押しても、光らせなおす
      item.classList.add('is-picked');
    };
    map.addEventListener('click', (e) => pick(e.target));
    map.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        pick(e.target);
      }
    });
  }

  const paint = () => {
    const shown = list.filter((e) => active === null || e.group === active);
    count.textContent = T.zukanCount(shown.length);
    grid.replaceChildren(
      ...shown.map((e) =>
        h(
          'li',
          e.pref ? { class: 'zukan-item', 'data-pref': e.pref } : { class: 'zukan-item' },
          figure(e.figure),
          h('p', { class: 'zukan-name' }, e.name, e.kana ? h('small', {}, e.kana) : null),
          e.note ? withRuby('p', 'zukan-note', e.note) : null,
        ),
      ),
    );
    for (const chip of chips.children) chip.setAttribute('aria-pressed', String((chip as HTMLElement).dataset.group === (active ?? '')));
    // 地図では、えらんだ地方だけを濃く出す
    if (map) map.dataset.region = active ?? '';
  };

  for (const group of [null, ...groups]) {
    const chip = h('button', { type: 'button', class: 'chip', 'data-group': group ?? '' }, group ?? T.zukanAll);
    // 都道府県ずかんでは、ボタンに地方の色を付けて、地図の色の見本にする
    if (map && group) chip.style.setProperty('--region', REGION_COLORS[groups.indexOf(group)]);
    chip.addEventListener('click', () => {
      active = group;
      paint();
    });
    chips.append(chip);
  }
  paint();

  root.replaceChildren(
    h(
      'div',
      { class: 'zukan-page' },
      h('header', { class: 'bar' }, homeButton(T.goHome), withRuby('h1', '', T.zukan[kind]), count),
      h(
        'main',
        { class: 'zukan-main' },
        // ほかの図鑑へ
        h(
          'nav',
          { class: 'zukan-tabs' },
          ...(Object.keys(T.zukan) as ZukanKind[]).map((k) => {
            const link = withRuby('a', k === kind ? 'btn btn-primary' : 'btn', T.zukan[k]);
            link.setAttribute('href', `#/zukan/${k}`);
            return link;
          }),
        ),
        map ? h('figure', { class: 'zukan-map' }, map, withRuby('figcaption', '', T.zukanMapNote)) : null,
        chips,
        grid,
        h('p', { class: 'page-foot' }, h('a', { class: 'btn btn-primary', href: '#/' }, T.goHome)),
      ),
    ),
  );
}
