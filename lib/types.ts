export type Grade = {
  threshold: number;
  gain: number;
  gamma: number;
  floor: number;
  stops: number[][];
};

export type Method = {
  layer: string;
  service: string;
  seasons: string[];
  datesUsed: Record<string, string[]>;
  grid: { width: number; height: number; degrees: number };
  background: string;
  thresholdDn: number;
  lightSum: string;
  litArea: string;
  unit: string;
  population: string;
  borders: string;
  nasaPhotographs: string;
  caveat: string;
  grade: Grade;
  backgrounds: Record<string, number>;
  moverRule: string;
};

export type CountrySeries = {
  iso3: string;
  name: string;
  continent: string;
  subregion: string;
  centroid: [number, number];
  frame: [number, number, number, number] | null;
  wrap: boolean;
  bounds: [number, number, number, number];
  pixels: number;
  low: boolean;
  land: number;
  pop: (number | null)[];
  sum: number[];
  lit: number[];
};

export type Mover = {
  iso3: string;
  id: string;
  name: string;
  country: string;
  pct: number;
  a: number;
  b: number;
};

export type WorldData = {
  product: string;
  years: number[];
  method: Method;
  global: {
    sum: number[];
    lit: number[];
    land: number;
    pop: number[];
    sumWithPop: number[];
  };
  countries: CountrySeries[];
  regionMovers: { brightening: Mover[]; dimming: Mover[] };
};

export type RegionSeries = {
  id: string;
  name: string;
  pixels: number;
  low: boolean;
  land: number;
  sum: number[];
  lit: number[];
};

export type RegionFile = {
  iso3: string;
  regions: RegionSeries[];
};
