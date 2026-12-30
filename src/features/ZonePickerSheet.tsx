import { useMemo, useState } from 'react';
import p from './Page.module.css';
import { Sheet } from '../components/Layout';
import { Button } from '../components/Basics';
import { Icon } from '../components/Icon';
import {
  filterFoods,
  FOOD_CATEGORIES,
  FOOD_CATEGORY_LABEL,
  foodAreasOf,
  shortAddress,
  type FoodCategory,
  type FoodEntry,
} from '../domain/food';
import { photoThemeAreasOf, type PhotoSpot, type PhotoSpotCategory, type PhotoTheme } from '../domain/photoSpots';

export function FoodPickerSheet({
  open,
  onClose,
  foods,
  selectedId,
  onSelect,
  onClear,
  onGoZone,
}: {
  open: boolean;
  onClose: () => void;
  foods: FoodEntry[];
  selectedId?: string;
  onSelect: (entry: FoodEntry) => void;
  onClear?: () => void;
  onGoZone?: () => void;
}) {
  const [cat, setCat] = useState<FoodCategory | 'all'>('all');
  const [area, setArea] = useState<string>('all');
  const [q, setQ] = useState('');

  const areas = useMemo(() => foodAreasOf(foods), [foods]);
  const activeArea = area !== 'all' && areas.includes(area) ? area : 'all';
  const list = useMemo(() => filterFoods(foods, cat, q, activeArea), [foods, cat, q, activeArea]);

  return (
    <Sheet open={open} onClose={onClose} title="从美食专区选择">
      <div className={p.pickerBody}>
        <label className={p.pickerSearch}>
          <Icon name="Search" size="sm" />
          <input
            type="search"
            enterKeyHint="search"
            placeholder="搜索美食、地区、店名…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="搜索美食"
          />
        </label>

        <div className={p.pickerChips} role="tablist" aria-label="按分类筛选">
          {(['all', ...FOOD_CATEGORIES.map((c) => c.key)] as (FoodCategory | 'all')[]).map((c) => (
            <button
              key={c}
              type="button"
              role="tab"
              aria-selected={cat === c}
              className={`${p.pickerChip} ${cat === c ? p.pickerChipOn : ''}`}
              onClick={() => setCat(c)}
            >
              {c === 'all' ? '全部分类' : FOOD_CATEGORY_LABEL[c]}
            </button>
          ))}
        </div>

        {areas.length > 0 && (
          <div className={p.pickerChips} role="tablist" aria-label="按地区分区筛选">
            <button
              type="button"
              role="tab"
              aria-selected={activeArea === 'all'}
              className={`${p.pickerChip} ${activeArea === 'all' ? p.pickerChipOn : ''}`}
              onClick={() => setArea('all')}
            >
              全部地区
            </button>
            {areas.map((a) => (
              <button
                key={a}
                type="button"
                role="tab"
                aria-selected={activeArea === a}
                className={`${p.pickerChip} ${activeArea === a ? p.pickerChipOn : ''}`}
                onClick={() => setArea(a)}
              >
                {a}
              </button>
            ))}
          </div>
        )}

        {foods.length === 0 ? (
          <div className={p.pickerEmpty}>
            <p>本趟旅程的美食专区还没有内容</p>
            {onGoZone && (
              <Button size="sm" icon="Plus" onClick={onGoZone}>
                去美食专区添加
              </Button>
            )}
          </div>
        ) : list.length === 0 ? (
          <p className={p.pickerEmpty}>当前筛选下没有匹配的美食</p>
        ) : (
          <div className={p.sheetList}>
            {list.map((fe) => {
              const on = fe.id === selectedId;
              return (
                <button
                  key={fe.id}
                  type="button"
                  className={p.pickItem}
                  onClick={() => {
                    onSelect(fe);
                    onClose();
                  }}
                >
                  <span className={`${p.check} ${on ? p.checkOn : ''}`}>{on && <Icon name="Check" size="xs" />}</span>
                  <span className={p.pickText}>
                    <span className={p.pickerItemTitle}>{fe.name}</span>
                    <span className={p.pickSub}>
                      {[FOOD_CATEGORY_LABEL[fe.category], fe.area, fe.restaurantName !== fe.name ? fe.restaurantName : '', fe.address ? shortAddress(fe.address) : '']
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {selectedId && onClear && (
          <div className={p.pickerFooter}>
            <Button
              type="button"
              variant="outline"
              block
              onClick={() => {
                onClear();
                onClose();
              }}
            >
              解除关联，改回手动输入
            </Button>
          </div>
        )}
      </div>
    </Sheet>
  );
}

export function PhotoThemePickerSheet({
  open,
  onClose,
  themes,
  spots,
  categories,
  selectedId,
  onSelect,
  onClear,
  onGoZone,
}: {
  open: boolean;
  onClose: () => void;
  themes: PhotoTheme[];
  spots: PhotoSpot[];
  categories: PhotoSpotCategory[];
  selectedId?: string;
  onSelect: (theme: PhotoTheme) => void;
  onClear?: () => void;
  onGoZone?: () => void;
}) {
  const [cat, setCat] = useState<string>('all');
  const [area, setArea] = useState<string>('all');
  const [q, setQ] = useState('');

  const catMap = useMemo(() => new Map(categories.map((c) => [c.key, c.label])), [categories]);
  const areas = useMemo(() => photoThemeAreasOf(themes), [themes]);
  const activeArea = area !== 'all' && areas.includes(area) ? area : 'all';

  const countByTheme = useMemo(() => {
    const m = new Map<string, { total: number; shot: number }>();
    for (const sp of spots) {
      const cur = m.get(sp.themeId) ?? { total: 0, shot: 0 };
      cur.total += 1;
      if (sp.shot) cur.shot += 1;
      m.set(sp.themeId, cur);
    }
    return m;
  }, [spots]);

  const list = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return themes.filter((t) => {
      if (cat !== 'all' && t.category !== cat) return false;
      if (activeArea !== 'all' && (t.area?.trim() ?? '') !== activeArea) return false;
      if (kw) {
        const hit =
          t.name.toLowerCase().includes(kw) ||
          (t.area ?? '').toLowerCase().includes(kw) ||
          (t.address ?? '').toLowerCase().includes(kw) ||
          spots.some((s) => s.themeId === t.id && s.name.toLowerCase().includes(kw));
        if (!hit) return false;
      }
      return true;
    });
  }, [themes, spots, cat, activeArea, q]);

  return (
    <Sheet open={open} onClose={onClose} title="从拍照机位专区选择">
      <div className={p.pickerBody}>
        <label className={p.pickerSearch}>
          <Icon name="Search" size="sm" />
          <input
            type="search"
            enterKeyHint="search"
            placeholder="搜索主题、地区、机位名…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="搜索拍照机位主题"
          />
        </label>

        <div className={p.pickerChips} role="tablist" aria-label="按分类筛选">
          <button
            type="button"
            role="tab"
            aria-selected={cat === 'all'}
            className={`${p.pickerChip} ${cat === 'all' ? p.pickerChipOn : ''}`}
            onClick={() => setCat('all')}
          >
            全部分类
          </button>
          {categories.map((c) => (
            <button
              key={c.key}
              type="button"
              role="tab"
              aria-selected={cat === c.key}
              className={`${p.pickerChip} ${cat === c.key ? p.pickerChipOn : ''}`}
              onClick={() => setCat(c.key)}
            >
              {c.label}
            </button>
          ))}
        </div>

        {areas.length > 0 && (
          <div className={p.pickerChips} role="tablist" aria-label="按地区分区筛选">
            <button
              type="button"
              role="tab"
              aria-selected={activeArea === 'all'}
              className={`${p.pickerChip} ${activeArea === 'all' ? p.pickerChipOn : ''}`}
              onClick={() => setArea('all')}
            >
              全部地区
            </button>
            {areas.map((a) => (
              <button
                key={a}
                type="button"
                role="tab"
                aria-selected={activeArea === a}
                className={`${p.pickerChip} ${activeArea === a ? p.pickerChipOn : ''}`}
                onClick={() => setArea(a)}
              >
                {a}
              </button>
            ))}
          </div>
        )}

        {themes.length === 0 ? (
          <div className={p.pickerEmpty}>
            <p>本趟旅程的拍照机位专区还没有主题</p>
            {onGoZone && (
              <Button size="sm" icon="Plus" onClick={onGoZone}>
                去拍照机位专区新建
              </Button>
            )}
          </div>
        ) : list.length === 0 ? (
          <p className={p.pickerEmpty}>当前筛选下没有匹配的主题</p>
        ) : (
          <div className={p.sheetList}>
            {list.map((t) => {
              const on = t.id === selectedId;
              const st = countByTheme.get(t.id);
              return (
                <button
                  key={t.id}
                  type="button"
                  className={p.pickItem}
                  onClick={() => {
                    onSelect(t);
                    onClose();
                  }}
                >
                  <span className={`${p.check} ${on ? p.checkOn : ''}`}>{on && <Icon name="Check" size="xs" />}</span>
                  <span className={p.pickText}>
                    <span className={p.pickerItemTitle}>{t.name}</span>
                    <span className={p.pickSub}>
                      {[catMap.get(t.category), t.area, st?.total ? `${st.shot}/${st.total} 个机位` : '', t.address]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {selectedId && onClear && (
          <div className={p.pickerFooter}>
            <Button
              type="button"
              variant="outline"
              block
              onClick={() => {
                onClear();
                onClose();
              }}
            >
              解除关联，改回手动输入
            </Button>
          </div>
        )}
      </div>
    </Sheet>
  );
}
