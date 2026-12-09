import { shuffle, type Rng } from './rng';
import type { Grade } from './snapshot';

// なかま集めゲーム。画面にちらばった言葉のカードを、同じなかま同士で重ねて 4 まいそろえる。
// ここには画面に関係しないしくみ (ゲームの作り方・重ねられるか・記録の比べ方) を置く。

/** 分野。日本の地理 / 歴史 / くらしと政治 / 世界 */
export type SortField = 'geo' | 'history' | 'life' | 'world';
export const SORT_FIELDS: readonly SortField[] = ['geo', 'history', 'life', 'world'];
export type SortLevel = 'easy' | 'normal' | 'hard';
export const SORT_LEVELS: readonly SortLevel[] = ['easy', 'normal', 'hard'];
/** レベルごとのなかまの数 */
export const LEVEL_SIZE: Record<SortLevel, number> = { easy: 5, normal: 7, hard: 10 };
/** 1 つのなかまのカードの数 */
export const GROUP_SIZE = 4;
/** 分野でしぼったときに、これより少ないなかましかない分野は、その学年では出さない */
export const MIN_FIELD = 5;

export interface SortCategory {
  /** 'geo-kanagawa' など */
  id: string;
  /** なかまの名前。ふりがなは「漢字(かんじ)」と書く */
  name: string;
  field: SortField;
  /** 習う学年。これより下の学年では出さない */
  grade: Grade;
  /** なかまの言葉 (5 語以上)。ゲームごとに 4 語をえらぶ */
  words: string[];
  /** 意味が重なるので、同じゲームに入れないなかまの id (どちらか一方に書けばよい) */
  avoid?: string[];
}

export interface SortGroup {
  id: string;
  name: string;
  words: string[];
}

export interface SortCard {
  id: string;
  word: string;
  /** なかまの id */
  cat: string;
}

export interface SortGame {
  groups: SortGroup[];
  cards: SortCard[];
}

/** ふりがなをのぞいた言葉 (くらべるときに使う) */
export const plain = (word: string) => word.replace(/\([ぁ-ん]+\)/g, '');

/** その学年・分野で出せるなかま */
export function availableCategories(all: readonly SortCategory[], grade: Grade, field: SortField | 'all'): SortCategory[] {
  return all.filter((c) => c.grade <= grade && (field === 'all' || c.field === field));
}

/** その学年でえらべる分野 (なかまが MIN_FIELD 以上あるもの) */
export function fieldsFor(all: readonly SortCategory[], grade: Grade): SortField[] {
  return SORT_FIELDS.filter((f) => availableCategories(all, grade, f).length >= MIN_FIELD);
}

/** 2 つのなかまを同じゲームに入れてはいけないか */
function clash(a: SortCategory, b: SortCategory): boolean {
  return !!a.avoid?.includes(b.id) || !!b.avoid?.includes(a.id);
}

/**
 * えらんだなかまのそれぞれで、使ってよい言葉。
 * ほかのなかまの言葉の一覧にも入っている言葉は、どちらのなかまか決められないので使わない
 */
function usableWords(chosen: readonly SortCategory[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const c of chosen) {
    const others = new Set(chosen.filter((o) => o !== c).flatMap((o) => o.words.map(plain)));
    out.set(
      c.id,
      c.words.filter((w) => !others.has(plain(w))),
    );
  }
  return out;
}

/** ゲームを 1 回分作る。なかまの数はレベルで決まる (出せるなかまが少なければ、その数まで) */
export function makeSortGame(
  all: readonly SortCategory[],
  opts: { grade: Grade; field: SortField | 'all'; level: SortLevel },
  rng: Rng,
): SortGame {
  const size = LEVEL_SIZE[opts.level];
  const chosen: SortCategory[] = [];
  for (const c of shuffle(availableCategories(all, opts.grade, opts.field), rng)) {
    if (chosen.length >= size) break;
    if (chosen.some((o) => clash(o, c))) continue;
    const usable = usableWords([...chosen, c]);
    if ([...usable.values()].some((words) => words.length < GROUP_SIZE)) continue;
    chosen.push(c);
  }
  const usable = usableWords(chosen);
  const groups = chosen.map((c) => ({ id: c.id, name: c.name, words: shuffle(usable.get(c.id)!, rng).slice(0, GROUP_SIZE) }));
  const cards = shuffle(
    groups.flatMap((g) => g.words.map((word) => ({ word, cat: g.id }))),
    rng,
  ).map((c, i) => ({ id: `c${i}`, ...c }));
  return { groups, cards };
}

/** 画面の上で重なっているカードのかたまり */
export interface Pile {
  cat: string;
  words: string[];
}

/** a を b に重ねられるか。同じなかまで、合わせて 4 まいまで */
export function canMerge(a: Pile, b: Pile): boolean {
  return a.cat === b.cat && a.words.length + b.words.length <= GROUP_SIZE;
}

/** 1 回のゲームの記録 */
export interface SortRecord {
  /** かかった時間 (ミリ秒) */
  ms: number;
  misses: number;
}

export const isSortRecord = (v: unknown): v is SortRecord =>
  !!v &&
  typeof (v as SortRecord).ms === 'number' &&
  typeof (v as SortRecord).misses === 'number' &&
  (v as SortRecord).ms >= 0 &&
  (v as SortRecord).misses >= 0;

/** よいほうの記録。ミスが少ないほう。同じなら時間が短いほう */
export function better(a: SortRecord, b: SortRecord): SortRecord {
  if (a.misses !== b.misses) return a.misses < b.misses ? a : b;
  return a.ms <= b.ms ? a : b;
}

/** ベスト記録をしまう名前 */
export const bestKey = (grade: Grade, field: SortField | 'all', level: SortLevel) => `sort:${grade}:${field}:${level}`;

/** その日はじめてクリアしたときにポイントをもらうための id (addClear に渡す) */
export const sortClearId = (date: string) => `sort:${date}`;
