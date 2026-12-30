import p from '../Page.module.css';
import { Sheet } from '../../components/Layout';
import { Button } from '../../components/Basics';
import { SwitchRow } from '../../components/Form';
import {
  applyFoodFilter,
  EMPTY_FOOD_FILTER,
  FOOD_CATEGORIES,
  foodAreasOf,
  NO_AREA_KEY,
  type FoodCategory,
  type FoodEntry,
  type FoodFilterCriteria,
} from '../../domain/food';

export function FoodFilterSheet({
  open,
  onClose,
  foods,
  value,
  onChange,
  onOpenEnrich,
}: {
  open: boolean;
  onClose: () => void;
  foods: FoodEntry[];
  value: FoodFilterCriteria;
  onChange: (next: FoodFilterCriteria) => void;
  onOpenEnrich?: () => void;
}) {
  const areas = foodAreasOf(foods);
  const missingAreaCount = foods.filter((f) => !f.area?.trim()).length;
  const matchedCount = applyFoodFilter(foods, value).length;

  const toggleCat = (cat: FoodCategory) => {
    const has = value.categories.includes(cat);
    onChange({
      ...value,
      categories: has ? value.categories.filter((c) => c !== cat) : [...value.categories, cat],
    });
  };

  const toggleArea = (a: string) => {
    const has = value.areas.includes(a);
    onChange({
      ...value,
      areas: has ? value.areas.filter((x) => x !== a) : [...value.areas, a],
    });
  };

  return (
    <Sheet open={open} onClose={onClose} title="自定义筛选">
      <div className={p.pickerBody}>
        <div className={p.filterGroup}>
          <div className={p.filterGroupHead}>
            <span className={p.filterGroupTitle}>美食分类（可多选）</span>
            {value.categories.length > 0 && (
              <button type="button" className={p.filterClearLink} onClick={() => onChange({ ...value, categories: [] })}>
                全部
              </button>
            )}
          </div>
          <div className={p.filterWrapChips}>
            {FOOD_CATEGORIES.map((c) => {
              const on = value.categories.includes(c.key);
              return (
                <button
                  key={c.key}
                  type="button"
                  className={`${p.pickerChip} ${on ? p.pickerChipOn : ''}`}
                  onClick={() => toggleCat(c.key)}
                >
                  {c.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className={p.filterGroup}>
          <div className={p.filterGroupHead}>
            <span className={p.filterGroupTitle}>地点分区（可多选）</span>
            {value.areas.length > 0 && (
              <button type="button" className={p.filterClearLink} onClick={() => onChange({ ...value, areas: [] })}>
                全部地区
              </button>
            )}
          </div>
          {areas.length === 0 && missingAreaCount === 0 ? (
            <p className={p.linkedCardHint}>还没有美食资料</p>
          ) : (
            <div className={p.filterWrapChips}>
              {areas.map((a) => {
                const on = value.areas.includes(a);
                return (
                  <button
                    key={a}
                    type="button"
                    className={`${p.pickerChip} ${on ? p.pickerChipOn : ''}`}
                    onClick={() => toggleArea(a)}
                  >
                    {a}
                  </button>
                );
              })}
              {missingAreaCount > 0 && (
                <button
                  type="button"
                  className={`${p.pickerChip} ${value.areas.includes(NO_AREA_KEY) ? p.pickerChipOn : ''}`}
                  onClick={() => toggleArea(NO_AREA_KEY)}
                >
                  未分地区 ({missingAreaCount})
                </button>
              )}
            </div>
          )}
        </div>

        <div className={p.filterGroup}>
          <span className={p.filterGroupTitle}>更多筛选条件</span>
          <SwitchRow
            label="只看有「推荐必吃」清单"
            on={!!value.onlyWithMustEat}
            onChange={(v) => onChange({ ...value, onlyWithMustEat: v })}
          />
          <SwitchRow
            label="只看已有照片"
            on={!!value.onlyWithPhoto}
            onChange={(v) => onChange({ ...value, onlyWithPhoto: v })}
          />
          {missingAreaCount > 0 && (
            <SwitchRow
              label={`只看未填地区（${missingAreaCount} 道）`}
              on={!!value.onlyMissingArea}
              onChange={(v) => onChange({ ...value, onlyMissingArea: v })}
            />
          )}
        </div>

        {missingAreaCount > 0 && onOpenEnrich && (
          <Button
            type="button"
            variant="link"
            icon="MapPin"
            onClick={() => {
              onClose();
              onOpenEnrich();
            }}
          >
            有 {missingAreaCount} 道美食还没分地区 · 让 AI 一键补全
          </Button>
        )}

        <div className={p.btnRow}>
          <Button type="button" variant="outline" onClick={() => onChange(EMPTY_FOOD_FILTER)}>
            重置
          </Button>
          <Button type="button" onClick={onClose}>
            查看 {matchedCount} 道
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
