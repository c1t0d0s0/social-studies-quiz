import { jstDate } from '../core/date';
import { mulberry32, shuffle } from '../core/rng';
import type { Grade } from '../core/snapshot';
import {
  GROUP_SIZE,
  LEVEL_SIZE,
  SORT_LEVELS,
  bestKey,
  canMerge,
  fieldsFor,
  makeSortGame,
  sortClearId,
  type SortField,
  type SortGroup,
  type SortLevel,
  type SortRecord,
} from '../core/sort';
import { addClear, balance, getBest, getGrade, saveBest } from '../core/storage';
import { PRACTICE_CATEGORY_IDS, SORT_CATEGORIES } from '../data/sort-categories';
import { h, hanamaru, homeButton, withRuby } from './dom';
import { REGION_COLORS } from './figure';
import { playChirp, playCorrect, playWrong, primeSound } from './sound';
import { sparrow } from './sparrow';
import { T } from './text';

// なかま集めゲームの画面。えらぶ画面 (#/sort)・ゲーム (#/sort/play/<分野>/<レベル>)・練習 (#/sort/practice)

export type SortChoice = SortField | 'all';
export const isSortChoice = (v: string | undefined): v is SortChoice => v === 'all' || v === 'geo' || v === 'history' || v === 'life' || v === 'world';
export const isSortLevel = (v: string | undefined): v is SortLevel => v === 'easy' || v === 'normal' || v === 'hard';

/** 完成したなかまの色 (10 種類まで) */
const GROUP_COLORS = [...REGION_COLORS, '#f6b38f', '#b9c98a'];

/** ミリ秒を「1:05」の形にする */
export const clock = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** その学年でえらべる分野 (ぜんぶ + なかまが足りる分野) */
export const choicesFor = (grade: Grade): SortChoice[] => ['all', ...fieldsFor(SORT_CATEGORIES, grade)];

function page(title: string, meta: Node | string, ...body: (Node | null)[]): HTMLElement {
  return h(
    'div',
    { class: 'sort-page' },
    h('header', { class: 'bar' }, homeButton(T.goHome), withRuby('h1', '', title), typeof meta === 'string' ? h('span', { class: 'bar-meta' }, meta) : meta),
    h('main', { class: 'sort-main' }, ...body),
  );
}

// ---- えらぶ画面 ----

export function renderSortMenu(root: HTMLElement): void {
  const grade = getGrade();
  const choices = choicesFor(grade);
  let field: SortChoice = 'all';

  const fieldChips = h('div', { class: 'zukan-chips', role: 'group', 'aria-label': T.sortFieldLabel });
  const levels = h('div', { class: 'sort-levels' });
  const paint = () => {
    for (const chip of fieldChips.children) chip.setAttribute('aria-pressed', String((chip as HTMLElement).dataset.field === field));
    levels.replaceChildren(
      ...SORT_LEVELS.map((level) => {
        const best = getBest(bestKey(grade, field, level));
        const link = h(
          'a',
          { class: 'sort-level', href: `#/sort/play/${field}/${level}` },
          h('b', {}, T.sortLevels[level]),
          h('span', { class: 'sort-level-size' }, T.sortGroups(LEVEL_SIZE[level])),
          h('span', { class: 'sort-level-best' }, best ? T.sortBest(clock(best.ms), best.misses) : T.sortNoBest),
        );
        return link;
      }),
    );
  };
  for (const f of ['all', 'geo', 'history', 'life', 'world'] as SortChoice[]) {
    const chip = withRuby('button', 'chip', T.sortFields[f]);
    chip.setAttribute('type', 'button');
    chip.dataset.field = f;
    if (!choices.includes(f)) chip.setAttribute('disabled', '');
    chip.addEventListener('click', () => {
      field = f;
      paint();
    });
    fieldChips.append(chip);
  }
  paint();

  const practice = withRuby('a', 'btn', T.sortPractice);
  practice.setAttribute('href', '#/sort/practice');
  root.replaceChildren(
    page(
      T.sortTitle,
      T.grade(grade),
      h('section', { class: 'sort-intro' }, sparrow(), h('div', {}, withRuby('p', 'lead', T.sortLead), h('p', {}, practice))),
      h('section', { class: 'sort-choose' }, h('h2', {}, T.sortFieldLabel), fieldChips, h('h2', {}, T.sortLevelLabel), levels),
    ),
  );
}

// ---- ゲームの板 (ゲームと練習で共通) ----

interface Pile {
  id: string;
  cat: string;
  words: string[];
  el: HTMLButtonElement;
}

interface BoardHooks {
  /** 重ねられた (正しく) */
  onMerge?: (pile: Pile, completed: boolean) => void;
  onMiss?: () => void;
  /** 全部そろった */
  onFinish: (rec: SortRecord) => void;
  /** 時間とミスの数が変わった */
  onTick?: (ms: number, misses: number) => void;
}

/**
 * カードをちらばらせた板と、今回のなかまの一覧を作る。
 * もどり値の el を画面に入れてから layout() をよぶ (大きさを測るため)。stop() で時計を止める
 */
function makeBoard(groups: SortGroup[], cards: { id: string; word: string; cat: string }[], hooks: BoardHooks, rng: () => number) {
  const color = new Map(groups.map((g, i) => [g.id, GROUP_COLORS[i % GROUP_COLORS.length]]));
  const goalItems = new Map<string, HTMLElement>();
  const goals = h(
    'ol',
    { class: 'sort-goals' },
    ...groups.map((g) => {
      const li = h('li', { class: 'sort-goal', style: `--group:${color.get(g.id)}` }, withRuby('p', 'sort-goal-name', g.name));
      goalItems.set(g.id, li);
      return li;
    }),
  );
  const board = h('div', { class: 'sort-board', role: 'group', 'aria-label': T.sortBoardLabel });
  const piles = new Map<string, Pile>();
  let selected: Pile | null = null;
  let misses = 0;
  let done = 0;
  const started = Date.now();
  let timer: number | null = window.setInterval(() => hooks.onTick?.(Date.now() - started, misses), 1000);

  const paintPile = (p: Pile) => {
    p.el.replaceChildren(...p.words.map((w) => withRuby('span', 'sort-word', w)));
    p.el.classList.toggle('is-stack', p.words.length > 1);
  };

  const place = (p: Pile, xPct: number, yPct: number) => {
    p.el.style.setProperty('--x', String(Math.round(xPct * 100) / 100));
    p.el.style.setProperty('--y', String(Math.round(yPct * 100) / 100));
  };

  /** カードが板からはみ出していたら、板の中にもどす (重ねて背が高くなったときなど) */
  const keepInside = (p: Pile) => {
    const bw = board.clientWidth;
    const bh = board.clientHeight;
    const left = Math.min(Math.max(p.el.offsetLeft, 0), Math.max(0, bw - p.el.offsetWidth));
    const top = Math.min(Math.max(p.el.offsetTop, 0), Math.max(0, bh - p.el.offsetHeight));
    if (left !== p.el.offsetLeft || top !== p.el.offsetTop) place(p, (left / bw) * 100, (top / bh) * 100);
  };

  const select = (p: Pile | null) => {
    selected?.el.setAttribute('aria-pressed', 'false');
    selected = p;
    p?.el.setAttribute('aria-pressed', 'true');
  };

  /** ちがうなかまだった。ゆらして、ミスを数える */
  const miss = (p: Pile) => {
    misses++;
    playWrong();
    p.el.classList.remove('is-shake');
    void p.el.offsetWidth;
    p.el.classList.add('is-shake');
    hooks.onMiss?.();
    hooks.onTick?.(Date.now() - started, misses);
  };

  /** from を to に重ねる。重ねられたら true */
  const merge = (from: Pile, to: Pile): boolean => {
    select(null);
    if (!canMerge(from, to)) {
      miss(from);
      return false;
    }
    to.words = [...to.words, ...from.words];
    from.el.remove();
    piles.delete(from.id);
    paintPile(to);
    shrink(to);
    keepInside(to);
    to.el.classList.remove('is-pop');
    void to.el.offsetWidth;
    to.el.classList.add('is-pop');
    const completed = to.words.length === GROUP_SIZE;
    if (completed) {
      // 完成したなかまは、上の一覧に入れる
      to.el.remove();
      piles.delete(to.id);
      const li = goalItems.get(to.cat)!;
      li.classList.add('is-done');
      li.append(h('ul', { class: 'sort-goal-words' }, ...to.words.map((w) => withRuby('li', '', w))));
      done++;
      playChirp(2);
      // 上の一覧が広がって板が下にずれるので、板を画面の残りに合わせ直す (カードの置き場所 % はそのまま)
      requestAnimationFrame(() => {
        if (done < groups.length && board.isConnected) {
          fit();
          shrinkAll();
        }
      });
    } else {
      playCorrect();
    }
    hooks.onMerge?.(to, completed);
    if (done === groups.length) {
      stop();
      finished();
      hooks.onFinish({ ms: Date.now() - started, misses });
    } else if (completed) {
      // 次にさわれるカードへフォーカスを移す (キーボードで遊んでいるとき、フォーカスが消えないように)
      if (document.activeElement === document.body) piles.values().next().value?.el.focus();
    }
    return true;
  };

  const stop = () => {
    if (timer !== null) clearInterval(timer);
    timer = null;
    window.removeEventListener('resize', onResize);
  };

  // ドラッグ。動かしていないときは「おした」とみなし、click でえらぶ
  let suppressClick = false;
  const startDrag = (p: Pile, ev: PointerEvent) => {
    if (ev.button !== 0) return;
    primeSound();
    const el = p.el;
    // ページの座標で持つ (ドラッグ中に画面がスクロールしても、ずれないように)
    const sx = ev.clientX + window.scrollX;
    const sy = ev.clientY + window.scrollY;
    let cx = ev.clientX;
    let cy = ev.clientY;
    let dragging = false;
    let over: Element | null = null;
    let raf = 0;
    const offset = () => [cx + window.scrollX - sx, cy + window.scrollY - sy];
    const targetAt = (x: number, y: number) =>
      document.elementsFromPoint(x, y).find((e) => e !== el && e.classList.contains('sort-pile') && board.contains(e)) ?? null;
    const update = () => {
      const [dx, dy] = offset();
      el.style.translate = `${dx}px ${dy}px`;
      const t = targetAt(cx, cy);
      if (t !== over) {
        over?.classList.remove('is-over');
        t?.classList.add('is-over');
        over = t;
      }
    };
    // 画面の上や下のはしまで持っていくと、スクロールする (板が画面より長いとき)
    const autoScroll = () => {
      const edge = 64;
      const vy = cy < edge ? -(edge - cy) / 3 : cy > window.innerHeight - edge ? (cy - (window.innerHeight - edge)) / 3 : 0;
      if (vy !== 0) {
        window.scrollBy(0, vy);
        update();
      }
      raf = requestAnimationFrame(autoScroll);
    };
    el.setPointerCapture(ev.pointerId);
    const move = (e: PointerEvent) => {
      cx = e.clientX;
      cy = e.clientY;
      const [dx, dy] = offset();
      if (!dragging && Math.hypot(dx, dy) < 6) return;
      if (!dragging) {
        dragging = true;
        el.classList.add('is-dragging');
        raf = requestAnimationFrame(autoScroll);
      }
      update();
    };
    const up = (e: PointerEvent) => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      cancelAnimationFrame(raf);
      over?.classList.remove('is-over');
      if (!dragging) return;
      suppressClick = true;
      el.classList.remove('is-dragging');
      const cancel = e.type === 'pointercancel';
      if (!cancel) {
        cx = e.clientX;
        cy = e.clientY;
      }
      const [dx, dy] = cancel ? [0, 0] : offset();
      el.style.translate = '';
      const t = cancel ? null : targetAt(cx, cy);
      const target = t ? piles.get((t as HTMLElement).dataset.pile ?? '') : undefined;
      if (target) {
        merge(p, target);
      } else {
        // 何もない所に置いた。そこへ動かす (板の外には出さない)
        const bw = board.clientWidth;
        const bh = board.clientHeight;
        const left = Math.min(Math.max(el.offsetLeft + dx, 0), bw - el.offsetWidth);
        const top = Math.min(Math.max(el.offsetTop + dy, 0), bh - el.offsetHeight);
        place(p, (left / bw) * 100, (top / bh) * 100);
      }
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  for (const c of cards) {
    const el = h('button', { type: 'button', class: 'sort-pile', 'data-pile': c.id, 'aria-pressed': 'false' }) as HTMLButtonElement;
    const p: Pile = { id: c.id, cat: c.cat, words: [c.word], el };
    paintPile(p);
    piles.set(c.id, p);
    el.addEventListener('pointerdown', (ev) => startDrag(p, ev));
    el.addEventListener('click', () => {
      if (suppressClick) {
        suppressClick = false;
        return;
      }
      primeSound();
      if (!piles.has(p.id)) return;
      if (selected === null) select(p);
      else if (selected === p) select(null);
      else merge(selected, p);
    });
    board.append(el);
  }

  /**
   * 板の大きさと、カードの大きさを決める。
   * 板は画面の残りの高さにぴったり合わせ (スクロールしなくても全部のカードが見えるように)、
   * カードの数に合わせて、ます目の列の数・カードの大きさ・字の大きさを変える
   */
  const fit = () => {
    const n = Math.max(1, cards.length);
    const w = board.clientWidth;
    const top = board.getBoundingClientRect().top + window.scrollY;
    const height = Math.max(240, window.innerHeight - top - 12);
    // ます目が、カードらしい横長 (よこ:たて = 2.1:1 くらい) になる列の数をえらぶ
    let cols = 1;
    let score = Infinity;
    for (let c = 2; c <= 10; c++) {
      const cellW = w / c;
      const cellH = height / Math.ceil(n / c);
      if (cellW < 58) break;
      const d = Math.abs(Math.log(cellW / cellH / 2.1));
      if (d < score) [cols, score] = [c, d];
    }
    const rows = Math.ceil(n / cols);
    const cellW = w / cols;
    const cellH = height / rows;
    const gap = 6;
    const cw = Math.min(cellW - gap, 8.5 * 16);
    const ch = Math.min(cellH - gap, 3.8 * 16);
    const fs = Math.max(10, Math.min(15, cw / 6.4, ch / 2.9));
    board.style.height = `${Math.floor(height)}px`;
    board.style.setProperty('--card-w', `${Math.floor(cw)}px`);
    board.style.setProperty('--card-h', `${Math.floor(ch)}px`);
    board.style.setProperty('--card-fs', `${fs.toFixed(1)}px`);
    return { cols, rows, cellW, cellH, cw, ch, w, height };
  };

  /**
   * 長い言葉 (「健康で 文化的な 生活を 送る 権利」など) で、カードが決めた高さに入らないときは、
   * そのカードだけ字を小さくする。はみ出したカードは、板の中にもどす
   */
  const shrink = (p: Pile) => {
    const limit = parseFloat(board.style.getPropertyValue('--card-h')) || 0;
    // 重ねたカードは言葉が多いので、はじめから少し小さい字にする
    const base = (parseFloat(board.style.getPropertyValue('--card-fs')) || 14) * (p.words.length > 1 ? 0.88 : 1);
    p.el.style.fontSize = '';
    if (!limit) return;
    for (let size = base; p.el.offsetHeight > limit + 1 && size > 8; size -= 0.5) p.el.style.fontSize = `${size - 0.5}px`;
  };
  const shrinkAll = () => {
    for (const p of piles.values()) shrink(p);
    for (const p of piles.values()) keepInside(p);
  };

  /** カードを板の上に、なるべく重ならないようにちらばらせる (ます目に 1 まいずつ入れて、ます目の中で少しずらす) */
  const layout = () => {
    const list = [...piles.values()];
    const { cols, rows, cellW, cellH, cw, ch, w, height } = fit();
    const cells = shuffle(
      Array.from({ length: cols * rows }, (_, i) => i),
      rng,
    ).slice(0, list.length);
    list.forEach((p, i) => {
      const col = cells[i] % cols;
      const row = Math.floor(cells[i] / cols);
      const x = col * cellW + rng() * Math.max(0, cellW - cw);
      const y = row * cellH + rng() * Math.max(0, cellH - ch);
      place(p, (x / w) * 100, (y / height) * 100);
    });
    shrinkAll();
    // カードの絵が先に出てから位置が決まるとちらつくので、置き終わってから見せる
    board.classList.add('is-ready');
    // 画面の大きさが変わったら (スマホを横にしたときなど)、板とカードの大きさだけを合わせ直す。置き場所 (%) はそのまま
    window.addEventListener('resize', onResize);
  };
  let resizeTimer = 0;
  const onResize = () => {
    clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      if (!board.isConnected) return;
      fit();
      shrinkAll();
    }, 150);
  };

  /** 全部そろったあと、上の一覧に言葉を全部出す (スマホでは、遊んでいる間は名前だけにしている) */
  const finished = () => goals.classList.add('is-finished');

  return { goals, board, layout, stop, finished, piles, total: groups.length };
}

// ---- ゲーム ----

/** ゲーム。もどり値は、ほかの画面に移るときの後かたづけ */
export function renderSortGame(root: HTMLElement, field: SortChoice, level: SortLevel): () => void {
  const grade = getGrade();
  const rng = mulberry32((Date.now() ^ Math.floor(Math.random() * 2 ** 31)) >>> 0);
  const game = makeSortGame(SORT_CATEGORIES, { grade, field, level }, rng);
  const meta = h('span', { class: 'bar-meta sort-clock', 'aria-live': 'off' }, T.sortMeta(clock(0), 0));
  const title = `${T.sortShort}（${T.sortFields[field].replace(/\([ぁ-ん]+\)/g, '')}・${T.sortLevels[level]}）`;

  const board = makeBoard(game.groups, game.cards, {
    onTick: (ms, misses) => (meta.textContent = T.sortMeta(clock(ms), misses)),
    onFinish: (rec) => showResult(rec),
  }, rng);

  root.replaceChildren(
    page(
      title,
      meta,
      h('section', { class: 'sort-top', 'aria-label': T.sortGoals }, h('h2', { class: 'sort-goals-title' }, T.sortGoals), h('p', { class: 'sort-goals-note' }, T.sortGoalsNote), board.goals),
      board.board,
    ),
  );
  board.layout();

  function showResult(rec: SortRecord): void {
    const newBest = saveBest(bestKey(grade, field, level), rec);
    const points = addClear(sortClearId(jstDate()));
    meta.textContent = T.sortMeta(clock(rec.ms), rec.misses);
    const result = h(
      'section',
      { class: 'quiz-result sort-result' },
      h(
        'div',
        { class: 'result-head' },
        hanamaru(),
        h('div', {}, h('h2', {}, T.sortDone), h('p', { class: 'result-sub' }, T.sortResult(clock(rec.ms), rec.misses)), h('p', { class: 'result-sub' }, rec.misses === 0 ? T.sortPerfect : T.sortGood)),
      ),
      newBest || points > 0
        ? h(
            'div',
            { class: 'result-stamp' },
            newBest ? withRuby('p', 'result-reward', T.sortNewBest) : null,
            points > 0 ? h('p', { class: 'result-reward' }, T.rewardClear(points)) : null,
            points > 0 ? h('p', { class: 'result-balance' }, `${T.pointsLabel} ${T.points(balance())}`) : null,
          )
        : null,
      h(
        'div',
        { class: 'result-actions' },
        h('button', { type: 'button', class: 'btn btn-primary', onclick: () => cleanup.replay() }, T.sortRetry),
        h('a', { class: 'btn', href: '#/sort' }, T.sortChoose),
        h('a', { class: 'btn', href: '#/' }, T.goHome),
      ),
    );
    board.board.replaceWith(result);
    result.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  const cleanup = {
    replay: () => {
      board.stop();
      const next = renderSortGame(root, field, level);
      dispose = next;
      window.scrollTo(0, 0);
    },
  };
  let dispose: () => void = () => board.stop();
  return () => dispose();
}

// ---- 練習 ----

/** 練習で使う言葉 (はじめに「北」と「南」を重ねてもらう) */
const PRACTICE_WORDS: Record<(typeof PRACTICE_CATEGORY_IDS)[number], string[]> = {
  'geo-direction': ['北', '南', '東', '西'],
  'life-fish': ['刺身(さしみ)', 'あさり', 'ウニ', 'わかめ'],
};

export function renderSortPractice(root: HTMLElement): () => void {
  const groups: SortGroup[] = PRACTICE_CATEGORY_IDS.map((id) => {
    const c = SORT_CATEGORIES.find((c) => c.id === id)!;
    return { id, name: c.name, words: PRACTICE_WORDS[id] };
  });
  const rng = mulberry32((Date.now() >>> 0) ^ 0x5eed);
  const cards = groups.flatMap((g) => g.words.map((word) => ({ word, cat: g.id }))).map((c, i) => ({ id: `p${i}`, ...c }));
  const bubble = withRuby('p', 'sort-bubble-text', T.sortPracticeSteps[0]);
  const guide = h('div', { class: 'sort-guide', role: 'status' }, sparrow(), h('div', { class: 'sort-bubble' }, bubble));
  let step = 0;
  let bubbleRef = bubble;
  const setText = (text: string) => {
    const next = withRuby('p', 'sort-bubble-text', text);
    bubbleRef.replaceWith(next);
    bubbleRef = next;
  };

  /** 光らせるカード (案内の中で、さわってほしいもの) */
  const hint = (words: string[]) => {
    for (const p of board.piles.values()) p.el.classList.toggle('is-hint', p.words.some((w) => words.includes(w)));
  };

  const board = makeBoard(
    groups,
    cards,
    {
      onMerge: (pile, completed) => {
        // 方位のなかまを、1. はじめて重ねる → 2. 完成させる の順に案内する
        if (pile.cat === 'geo-direction') {
          if (completed) step = 2;
          else if (step === 0) step = 1;
        }
        setText(T.sortPracticeSteps[step]);
        hint(step === 1 ? ['北', '南', '東', '西'] : step === 0 ? ['北', '南'] : []);
      },
      onMiss: () => setText(T.sortPracticeWrong),
      onFinish: () => {
        setText(T.sortPracticeDone);
        const start = h('a', { class: 'btn btn-primary', href: '#/sort' }, T.sortStart);
        const again = withRuby('button', 'btn', T.sortPracticeAgain);
        again.setAttribute('type', 'button');
        again.addEventListener('click', () => {
          dispose = renderSortPractice(root);
          window.scrollTo(0, 0);
        });
        board.board.replaceWith(h('div', { class: 'result-actions sort-practice-end' }, hanamaru(), start, again));
      },
    },
    rng,
  );

  root.replaceChildren(
    page(
      T.sortPracticeTitle,
      '',
      guide,
      h('section', { class: 'sort-top', 'aria-label': T.sortGoals }, h('h2', { class: 'sort-goals-title' }, T.sortGoals), board.goals),
      board.board,
    ),
  );
  board.layout();
  hint(['北', '南']);
  let dispose: () => void = () => board.stop();
  return () => dispose();
}
