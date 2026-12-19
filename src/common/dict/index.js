// 单元清单 + 字节偏移（由 tools/dict/gen_words.py 生成，勿手改。已剔除专有名词）
export const UNITS = [
  { id: "u00", book: "必修第一册", unit: "Welcome Unit", count: 54, off: 0, len: 2710 },
  { id: "u01", book: "必修第一册", unit: "Unit 1", count: 53, off: 2710, len: 2608 },
  { id: "u02", book: "必修第一册", unit: "Unit 2", count: 59, off: 5318, len: 2756 },
  { id: "u03", book: "必修第一册", unit: "Unit 3", count: 59, off: 8074, len: 2672 },
  { id: "u04", book: "必修第一册", unit: "Unit 4", count: 64, off: 10746, len: 2960 },
  { id: "u05", book: "必修第一册", unit: "Unit 5", count: 47, off: 13706, len: 2212 },
  { id: "u06", book: "必修第二册", unit: "Unit 1", count: 80, off: 15918, len: 3802 },
  { id: "u07", book: "必修第二册", unit: "Unit 2", count: 80, off: 19720, len: 3346 },
  { id: "u08", book: "必修第二册", unit: "Unit 3", count: 60, off: 23066, len: 2822 },
  { id: "u09", book: "必修第二册", unit: "Unit 4", count: 65, off: 25888, len: 2990 },
  { id: "u10", book: "必修第二册", unit: "Unit 5", count: 69, off: 28878, len: 3242 },
  { id: "u11", book: "必修第三册", unit: "Unit 1", count: 93, off: 32120, len: 4456 },
  { id: "u12", book: "必修第三册", unit: "Unit 2", count: 92, off: 36576, len: 4274 },
  { id: "u13", book: "必修第三册", unit: "Unit 3", count: 69, off: 40850, len: 3392 },
  { id: "u14", book: "必修第三册", unit: "Unit 4", count: 80, off: 44242, len: 3770 },
  { id: "u15", book: "必修第三册", unit: "Unit 5", count: 73, off: 48012, len: 3548 },
  { id: "u16", book: "选择性必修第一册", unit: "Unit 1", count: 70, off: 51560, len: 3570 },
  { id: "u17", book: "选择性必修第一册", unit: "Unit 2", count: 75, off: 55130, len: 3608 },
  { id: "u18", book: "选择性必修第一册", unit: "Unit 3", count: 66, off: 58738, len: 3366 },
  { id: "u19", book: "选择性必修第一册", unit: "Unit 4", count: 69, off: 62104, len: 3344 },
  { id: "u20", book: "选择性必修第一册", unit: "Unit 5", count: 66, off: 65448, len: 3334 },
  { id: "u21", book: "选择性必修第二册", unit: "Unit 1", count: 79, off: 68782, len: 3924 },
  { id: "u22", book: "选择性必修第二册", unit: "Unit 2", count: 75, off: 72706, len: 3740 },
  { id: "u23", book: "选择性必修第二册", unit: "Unit 3", count: 66, off: 76446, len: 2750 },
  { id: "u24", book: "选择性必修第二册", unit: "Unit 4", count: 56, off: 79196, len: 2692 },
  { id: "u25", book: "选择性必修第二册", unit: "Unit 5", count: 72, off: 81888, len: 3558 },
  { id: "u26", book: "选择性必修第三册", unit: "Unit 1", count: 65, off: 85446, len: 3386 },
  { id: "u27", book: "选择性必修第三册", unit: "Unit 2", count: 54, off: 88832, len: 2482 },
  { id: "u28", book: "选择性必修第三册", unit: "Unit 3", count: 58, off: 91314, len: 2690 },
  { id: "u29", book: "选择性必修第三册", unit: "Unit 4", count: 61, off: 94004, len: 2930 },
  { id: "u30", book: "选择性必修第三册", unit: "Unit 5", count: 69, off: 96934, len: 3284 },
  { id: "u31", book: "选择性必修第四册", unit: "Unit 1", count: 66, off: 100218, len: 3226 },
  { id: "u32", book: "选择性必修第四册", unit: "Unit 2", count: 66, off: 103444, len: 2806 },
  { id: "u33", book: "选择性必修第四册", unit: "Unit 3", count: 43, off: 106250, len: 2094 },
  { id: "u34", book: "选择性必修第四册", unit: "Unit 4", count: 61, off: 108344, len: 2740 },
  { id: "u35", book: "选择性必修第四册", unit: "Unit 5", count: 62, off: 111084, len: 2848 },
];
export const TOTAL = 2396;
export const BYTES = 113932;

export function unitById(id) {
  for (let i = 0; i < UNITS.length; i++) { if (UNITS[i].id === id) { return UNITS[i]; } }
  return null;
}
