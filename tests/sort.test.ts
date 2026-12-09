import { describe, expect, it } from 'vitest';
import { mergeBests, mergeSnapshots } from '../src/core/merge';
import { mulberry32 } from '../src/core/rng';
import { emptySnapshot, fromAppDoc, hasRecords, toAppDoc, GRADES, type Snapshot } from '../src/core/snapshot';
import {
  GROUP_SIZE,
  LEVEL_SIZE,
  MIN_FIELD,
  SORT_LEVELS,
  availableCategories,
  better,
  canMerge,
  fieldsFor,
  makeSortGame,
  plain,
} from '../src/core/sort';
import { PRACTICE_CATEGORY_IDS, SORT_CATEGORIES } from '../src/data/sort-categories';
import { kanjiBeyondGrade3 } from './kanji';

/** ふりがなの付いた漢字をのぞく (3 年の漢字の検査で使う) */
const withoutRuby = (text: string) => text.replace(/[一-龠々ヶノ]+\([ぁ-ん]+\)/g, '');
const byId = new Map(SORT_CATEGORIES.map((c) => [c.id, c]));

describe('なかま集めの言葉', () => {
  it('id と名前がかぶらず、どのなかまも 5 語以上で、同じ言葉がない', () => {
    expect(byId.size).toBe(SORT_CATEGORIES.length);
    expect(new Set(SORT_CATEGORIES.map((c) => plain(c.name))).size).toBe(SORT_CATEGORIES.length);
    for (const c of SORT_CATEGORIES) {
      expect(c.words.length, c.id).toBeGreaterThanOrEqual(5);
      expect(new Set(c.words.map(plain)).size, c.id).toBe(c.words.length);
    }
  });

  it('avoid に書いたなかまは、ぜんぶある', () => {
    for (const c of SORT_CATEGORIES) for (const id of c.avoid ?? []) expect(byId.has(id), `${c.id} → ${id}`).toBe(true);
    for (const id of PRACTICE_CATEGORY_IDS) expect(byId.has(id)).toBe(true);
  });

  it('ふりがなの書き方が正しい (読みが漢字の数より短くない)', () => {
    for (const c of SORT_CATEGORIES) {
      for (const text of [c.name, ...c.words]) {
        expect(text, c.id).not.toMatch(/\((?![ぁ-ん]+\))/);
        for (const [, kanji, kana] of text.matchAll(/([一-龠々ヶノ]+)\(([ぁ-ん]+)\)/g)) {
          expect(kana.length, `${c.id}: ${kanji}(${kana})`).toBeGreaterThanOrEqual(kanji.length);
        }
      }
    }
  });

  it('3 年のなかまは、4 年からの漢字にふりがなが付いている', () => {
    for (const c of SORT_CATEGORIES.filter((c) => c.grade === 3)) {
      for (const text of [c.name, ...c.words]) expect(kanjiBeyondGrade3(withoutRuby(text)), `${c.id}: ${text}`).toEqual([]);
    }
  });

  it('どの学年でも、ぜんぶの分野から 10 種類以上をえらべ、えらべる分野は 5 種類以上ある', () => {
    for (const grade of GRADES) {
      expect(availableCategories(SORT_CATEGORIES, grade, 'all').length, `${grade}年`).toBeGreaterThanOrEqual(LEVEL_SIZE.hard);
      const fields = fieldsFor(SORT_CATEGORIES, grade);
      expect(fields.length, `${grade}年`).toBeGreaterThan(0);
      for (const f of fields) expect(availableCategories(SORT_CATEGORIES, grade, f).length).toBeGreaterThanOrEqual(MIN_FIELD);
    }
  });
});

describe('なかま集めのゲームの作り方', () => {
  const cases = GRADES.flatMap((grade) =>
    (['all', ...fieldsFor(SORT_CATEGORIES, grade)] as const).flatMap((field) => SORT_LEVELS.map((level) => ({ grade, field, level }))),
  );

  it.each(cases)('$grade 年・$field・$level', ({ grade, field, level }) => {
    const rng = mulberry32(grade * 1000 + level.length);
    const pool = availableCategories(SORT_CATEGORIES, grade, field);
    for (let n = 0; n < 200; n++) {
      const game = makeSortGame(SORT_CATEGORIES, { grade, field, level }, rng);
      // 分野でしぼると、出せるなかまがレベルの数より少ないことがある
      expect(game.groups.length).toBeLessThanOrEqual(LEVEL_SIZE[level]);
      expect(game.groups.length).toBeGreaterThanOrEqual(Math.min(LEVEL_SIZE[level], MIN_FIELD, pool.length));
      expect(game.cards.length).toBe(game.groups.length * GROUP_SIZE);
      expect(new Set(game.cards.map((c) => plain(c.word))).size).toBe(game.cards.length);
      const chosen = game.groups.map((g) => byId.get(g.id)!);
      for (const c of chosen) {
        expect(c.grade).toBeLessThanOrEqual(grade);
        if (field !== 'all') expect(c.field).toBe(field);
        for (const o of chosen) if (o !== c) expect(c.avoid ?? [], `${c.id} と ${o.id}`).not.toContain(o.id);
      }
      for (const g of game.groups) {
        expect(g.words.length).toBe(GROUP_SIZE);
        // どの言葉も、ほかのなかまの一覧には入っていない
        const others = new Set(chosen.filter((c) => c.id !== g.id).flatMap((c) => c.words.map(plain)));
        for (const w of g.words) expect(others.has(plain(w)), `${g.id}: ${w}`).toBe(false);
      }
    }
  });

  it('むずかしいでは、ぜんぶの分野から 10 種類がそろう', () => {
    for (const grade of GRADES) {
      const rng = mulberry32(grade);
      for (let n = 0; n < 100; n++) expect(makeSortGame(SORT_CATEGORIES, { grade, field: 'all', level: 'hard' }, rng).groups.length).toBe(10);
    }
  });
});

describe('カードを重ねる', () => {
  it('同じなかまで、合わせて 4 まいまでなら重ねられる', () => {
    expect(canMerge({ cat: 'a', words: ['1'] }, { cat: 'a', words: ['2'] })).toBe(true);
    expect(canMerge({ cat: 'a', words: ['1', '2'] }, { cat: 'a', words: ['3', '4'] })).toBe(true);
    expect(canMerge({ cat: 'a', words: ['1', '2'] }, { cat: 'a', words: ['3', '4', '5'] })).toBe(false);
    expect(canMerge({ cat: 'a', words: ['1'] }, { cat: 'b', words: ['2'] })).toBe(false);
  });
});

describe('なかま集めのベスト記録', () => {
  it('ミスが少ないほう、同じなら時間が短いほうがよい', () => {
    expect(better({ ms: 9000, misses: 0 }, { ms: 1000, misses: 1 })).toEqual({ ms: 9000, misses: 0 });
    expect(better({ ms: 9000, misses: 2 }, { ms: 1000, misses: 2 })).toEqual({ ms: 1000, misses: 2 });
  });

  it('2 か所の記録は、名前ごとによいほうになり、何回・どの順で合わせても同じ', () => {
    const a = { 'sort:3:all:easy': { ms: 5000, misses: 1 }, 'sort:3:life:easy': { ms: 4000, misses: 0 } };
    const b = { 'sort:3:all:easy': { ms: 7000, misses: 0 }, 'sort:4:geo:hard': { ms: 9000, misses: 3 } };
    const m = mergeBests(a, b);
    expect(m).toEqual({
      'sort:3:all:easy': { ms: 7000, misses: 0 },
      'sort:3:life:easy': { ms: 4000, misses: 0 },
      'sort:4:geo:hard': { ms: 9000, misses: 3 },
    });
    expect(mergeBests(b, a)).toEqual(m);
    expect(mergeBests(m, a)).toEqual(m);
    const s: Snapshot = { ...emptySnapshot(), bests: a };
    expect(mergeSnapshots(s, s)).toEqual(s);
  });

  it('Firestore に保存して読みこんでも変わらず、こわれた記録は読みこまない', () => {
    const s: Snapshot = { ...emptySnapshot(), bests: { 'sort:5:world:normal': { ms: 61000, misses: 2 } } };
    expect(hasRecords(s)).toBe(true);
    expect(fromAppDoc(toAppDoc(s, 1)).bests).toEqual(s.bests);
    const doc = toAppDoc(s, 1);
    doc.settings.bests = { ok: { ms: 1, misses: 0 }, bad: { ms: 'x', misses: 0 }, neg: { ms: -1, misses: 0 } };
    expect(fromAppDoc(doc).bests).toEqual({ ok: { ms: 1, misses: 0 } });
  });
});
