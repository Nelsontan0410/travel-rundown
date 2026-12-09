import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/schema';
import { categoriesOfTrip, sortSpots, sortThemes, type PhotoSpot, type PhotoSpotCategory, type PhotoTheme } from '../domain/photoSpots';
import type { Trip } from '../domain/types';

export interface PhotoZoneData {
  trip: Trip;
  categories: PhotoSpotCategory[];
  themes: PhotoTheme[];
  spots: PhotoSpot[];
  spotsByTheme: Map<string, PhotoSpot[]>;
}

/** 当前旅程的拍照机位专区数据（自定义分类 + 主题 + 机位） */
export function usePhotoZone(tripId: string | null | undefined): PhotoZoneData | null | undefined {
  return useLiveQuery(async () => {
    if (!tripId) return null;
    const trip = await db.trips.get(tripId);
    if (!trip) return null;
    const [themesRaw, spotsRaw] = await Promise.all([
      db.photoThemes.where('tripId').equals(tripId).toArray(),
      db.photoSpots.where('tripId').equals(tripId).toArray(),
    ]);
    const themes = sortThemes(themesRaw);
    const spots = sortSpots(spotsRaw);
    const spotsByTheme = new Map<string, PhotoSpot[]>();
    for (const s of spots) {
      const list = spotsByTheme.get(s.themeId);
      if (list) list.push(s);
      else spotsByTheme.set(s.themeId, [s]);
    }
    return {
      trip,
      categories: categoriesOfTrip(trip.photoCategories),
      themes,
      spots,
      spotsByTheme,
    };
  }, [tripId]);
}

/** 单个拍照主题及其下的机位 */
export function usePhotoTheme(themeId: string | undefined) {
  return useLiveQuery(async () => {
    if (!themeId) return null;
    const theme = await db.photoThemes.get(themeId);
    if (!theme) return null;
    const [trip, spotsRaw] = await Promise.all([
      db.trips.get(theme.tripId),
      db.photoSpots.where('themeId').equals(themeId).toArray(),
    ]);
    if (!trip) return null;
    return {
      trip,
      theme,
      categories: categoriesOfTrip(trip.photoCategories),
      spots: sortSpots(spotsRaw),
    };
  }, [themeId]);
}
