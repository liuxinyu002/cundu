/*
 * v1.3 Schema 种子作品（Phase 1 硬编码；Phase 2 由 corner_read.db + IPC 取代）。
 * 字段契约见 DATA.md §3 / §6。content_hash 为占位值，P2 编译期重新计算。
 */

export type Category = "poem" | "prose" | "story";
export type AnnotationTarget = "body" | "title" | "preface";
export type LayoutTier = "S" | "M" | "L";

export interface Annotation {
  target: AnnotationTarget;
  /** target 为 body 时为段落索引；title / preface 时为 null */
  paragraph_index: number | null;
  term: string;
  occurrence: number;
  phonetic: string | null;
  explanation: string;
}

export interface Work {
  id: string;
  title: string;
  subtitle: string | null;
  author: string;
  era_or_period: string | null;
  translator: string | null;
  category: Category;
  preface: string | null;
  paragraphs: string[];
  /** 在哪些 paragraph_index 下方插入分阕留白 */
  stanza_breaks: number[] | null;
  postscript: string | null;
  estimated_read_minutes: number;
  annotations: Annotation[];
  source_reference: string;
  rights_status: "public_domain" | "licensed" | "original";
  _computed: {
    char_count: number;
    layout_tier: LayoutTier;
    target_width_px: number;
    content_hash: string;
  };
}

export const seedQueue: Work[] = [
  {
    id: "poem_song_liuzongyuan_001",
    title: "江雪",
    subtitle: null,
    author: "柳宗元",
    era_or_period: "唐",
    translator: null,
    category: "poem",
    preface: null,
    paragraphs: ["千山鸟飞绝，", "万径人踪灭。", "孤舟蓑笠翁，", "独钓寒江雪。"],
    stanza_breaks: null,
    postscript: null,
    estimated_read_minutes: 1,
    annotations: [
      {
        target: "body",
        paragraph_index: 1,
        term: "万径",
        occurrence: 1,
        phonetic: null,
        explanation: "虚指千万条小路，极言雪后天地空旷寂寥。",
      },
      {
        target: "body",
        paragraph_index: 2,
        term: "蓑笠",
        occurrence: 1,
        phonetic: "suō lì",
        explanation: "蓑衣与斗笠，均为渔翁御雪挡雨的装具。",
      },
    ],
    source_reference: "中华书局《柳宗元集》卷四十三",
    rights_status: "public_domain",
    _computed: {
      char_count: 20,
      layout_tier: "S",
      target_width_px: 240,
      content_hash: "3c91d0aa",
    },
  },
  {
    id: "poem_song_yanshu_001",
    title: "浣溪沙",
    subtitle: "一曲新词酒一杯",
    author: "晏殊",
    era_or_period: "宋",
    translator: null,
    category: "poem",
    preface: null,
    paragraphs: [
      "一曲新词酒一杯，",
      "去年天气旧亭台。",
      "夕阳西下几时回？",
      "无可奈何花落去，",
      "似曾相识燕归来。",
      "小园香径独徘徊。",
    ],
    stanza_breaks: [2],
    postscript: null,
    estimated_read_minutes: 1,
    annotations: [
      {
        target: "title",
        paragraph_index: null,
        term: "浣溪沙",
        occurrence: 1,
        phonetic: null,
        explanation: "词牌名，原为唐教坊曲名，因西施浣纱典故得名。",
      },
      {
        target: "body",
        paragraph_index: 3,
        term: "无可奈何",
        occurrence: 1,
        phonetic: null,
        explanation: "无可如何、没有办法，写对春归花落的怅惘。",
      },
      {
        target: "body",
        paragraph_index: 4,
        term: "燕归来",
        occurrence: 1,
        phonetic: null,
        explanation: "燕子似曾相识，去而复返，暗喻物是人非。",
      },
      {
        target: "body",
        paragraph_index: 5,
        term: "香径",
        occurrence: 1,
        phonetic: null,
        explanation: "花园中飘散着落花余香的小路，犹带春意。",
      },
    ],
    source_reference: "中华书局《珠玉词》",
    rights_status: "public_domain",
    _computed: {
      char_count: 42,
      layout_tier: "S",
      target_width_px: 240,
      content_hash: "51b7e8c2",
    },
  },
  {
    id: "poem_song_dufu_001",
    title: "春望",
    subtitle: null,
    author: "杜甫",
    era_or_period: "唐",
    translator: null,
    category: "poem",
    preface: null,
    paragraphs: [
      "国破山河在，",
      "城春草木深。",
      "感时花溅泪，",
      "恨别鸟惊心。",
      "烽火连三月，",
      "家书抵万金。",
      "白头搔更短，",
      "浑欲不胜簪。",
    ],
    stanza_breaks: null,
    postscript: null,
    estimated_read_minutes: 1,
    annotations: [
      {
        target: "body",
        paragraph_index: 2,
        term: "溅",
        occurrence: 1,
        phonetic: "jiàn",
        explanation: "感伤时局，见春花开反而使之落泪。",
      },
      {
        target: "body",
        paragraph_index: 7,
        term: "簪",
        occurrence: 1,
        phonetic: "zān",
        explanation: "束发的簪子；不胜簪，谓头发稀短插不住簪。",
      },
      {
        target: "body",
        paragraph_index: 7,
        term: "浑欲",
        occurrence: 1,
        phonetic: null,
        explanation: "简直想要；浑，意为简直，极言愁绪催人老。",
      },
    ],
    source_reference: "中华书局《杜诗详注》卷四",
    rights_status: "public_domain",
    _computed: {
      char_count: 40,
      layout_tier: "S",
      target_width_px: 240,
      content_hash: "9d04f7b1",
    },
  },
  {
    id: "prose_song_sushi_002",
    title: "记承天寺夜游",
    subtitle: null,
    author: "苏轼",
    era_or_period: "宋",
    translator: null,
    category: "prose",
    preface: null,
    paragraphs: [
      "元丰六年十月十二日夜，解衣欲睡，月色入户，欣然起行。",
      "念无与为乐者，遂至承天寺寻张怀民。",
      "怀民亦未寝，相与步于中庭。",
      "庭下如积水空明，水中藻、荇交横，盖竹柏影也。",
      "何夜无月？何处无竹柏？但少闲人如吾两人者耳。",
    ],
    stanza_breaks: null,
    postscript: null,
    estimated_read_minutes: 1,
    annotations: [
      {
        target: "body",
        paragraph_index: 0,
        term: "户",
        occurrence: 1,
        phonetic: null,
        explanation: "门户。谓月光照进门内，引人欣然起身。",
      },
      {
        target: "body",
        paragraph_index: 1,
        term: "念",
        occurrence: 1,
        phonetic: null,
        explanation: "考虑、想到；念无与为乐者即想到无人同乐。",
      },
      {
        target: "body",
        paragraph_index: 1,
        term: "遂",
        occurrence: 1,
        phonetic: "suì",
        explanation: "于是、就；表示承上文而来，顺势而为。",
      },
      {
        target: "body",
        paragraph_index: 3,
        term: "藻荇",
        occurrence: 1,
        phonetic: "zǎo xìng",
        explanation: "藻、荇皆水草，此处比喻月光下竹柏交错的影子。",
      },
      {
        target: "body",
        paragraph_index: 4,
        term: "闲人",
        occurrence: 1,
        phonetic: null,
        explanation: "清闲之人，亦含被贬谪者的自嘲与旷达。",
      },
    ],
    source_reference: "中华书局《苏轼文集》卷七十一",
    rights_status: "public_domain",
    _computed: {
      char_count: 97,
      layout_tier: "M",
      target_width_px: 340,
      content_hash: "c44a1e9f",
    },
  },
  {
    id: "prose_ming_zhangdai_001",
    title: "湖心亭看雪",
    subtitle: null,
    author: "张岱",
    era_or_period: "明末清初",
    translator: null,
    category: "prose",
    preface: null,
    paragraphs: [
      "崇祯五年十二月，余住西湖。",
      "大雪三日，湖中人鸟声俱绝。",
      "是日更定矣，余拏一小舟，拥毳衣炉火，独往湖心亭看雪。",
      "雾凇沆砀，天与云与山与水，上下一白。",
      "湖上影子，惟长堤一痕、湖心亭一点、与余舟一芥、舟中人两三粒而已。",
      "到亭上，有两人铺毡对坐，一童子烧酒炉正沸。",
      "见余，大喜曰：“湖中焉得更有此人！”拉余同饮。余强饮三大白而别。",
      "问其姓氏，是金陵人，客此。",
      "及下船，舟子喃喃曰：“莫说相公痴，更有痴似相公者。”",
    ],
    stanza_breaks: null,
    postscript: null,
    estimated_read_minutes: 2,
    annotations: [
      {
        target: "body",
        paragraph_index: 2,
        term: "更定",
        occurrence: 1,
        phonetic: "gēng dǐng",
        explanation: "更，古代夜间计时单位；更定指初更已过，约晚八时。",
      },
      {
        target: "body",
        paragraph_index: 2,
        term: "拏",
        occurrence: 1,
        phonetic: "ná",
        explanation: "牵引、划动之意，此处指撑船前行。",
      },
      {
        target: "body",
        paragraph_index: 2,
        term: "毳",
        occurrence: 1,
        phonetic: "cuì",
        explanation: "鸟兽细毛；毳衣即细毛皮衣，御寒之具。",
      },
      {
        target: "body",
        paragraph_index: 3,
        term: "沆砀",
        occurrence: 1,
        phonetic: "hàng dàng",
        explanation: "水面雾气弥漫、白茫茫一片的样子。",
      },
      {
        target: "body",
        paragraph_index: 4,
        term: "芥",
        occurrence: 1,
        phonetic: "jiè",
        explanation: "小草，用以比喻小舟如一根小草般微小。",
      },
      {
        target: "body",
        paragraph_index: 6,
        term: "强饮",
        occurrence: 1,
        phonetic: "qiǎng",
        explanation: "尽力地饮；强，竭力、尽量之意，以酬知遇。",
      },
      {
        target: "body",
        paragraph_index: 7,
        term: "客此",
        occurrence: 1,
        phonetic: null,
        explanation: "客居此地，说明二人并非杭州本地人。",
      },
    ],
    source_reference: "《陶庵梦忆》卷三 · 中华书局点校本",
    rights_status: "public_domain",
    _computed: {
      char_count: 163,
      layout_tier: "M",
      target_width_px: 340,
      content_hash: "e7b2c35d",
    },
  },
  {
    id: "poem_song_sushi_002",
    title: "水调歌头",
    subtitle: "丙辰中秋",
    author: "苏轼",
    era_or_period: "宋",
    translator: null,
    category: "poem",
    preface: "丙辰中秋，欢饮达旦，大醉，作此篇，兼怀子由。",
    paragraphs: [
      "明月几时有？把酒问青天。",
      "不知天上宫阙，今夕是何年。",
      "我欲乘风归去，又恐琼楼玉宇，高处不胜寒。",
      "起舞弄清影，何似在人间。",
      "转朱阁，低绮户，照无眠。",
      "不应有恨，何事长向别时圆？",
      "人有悲欢离合，月有阴晴圆缺，此事古难全。",
      "但愿人长久，千里共婵娟。",
    ],
    stanza_breaks: [3],
    postscript:
      "胡仔《苕溪渔隐丛话》评：「中秋词自东坡《水调歌头》一出，余词尽废。」",
    estimated_read_minutes: 2,
    annotations: [
      {
        target: "preface",
        paragraph_index: null,
        term: "子由",
        occurrence: 1,
        phonetic: null,
        explanation: "苏轼之弟苏辙，字子由，时任齐州掌书记。",
      },
      {
        target: "body",
        paragraph_index: 4,
        term: "绮户",
        occurrence: 1,
        phonetic: "qǐ hù",
        explanation: "雕饰华美的门窗。",
      },
      {
        target: "body",
        paragraph_index: 7,
        term: "婵娟",
        occurrence: 1,
        phonetic: "chán juān",
        explanation: "本义姿态美好，此处指代明月。",
      },
    ],
    source_reference: "《东坡乐府笺》卷一 · 龙榆生校笺本",
    rights_status: "public_domain",
    _computed: {
      char_count: 148,
      layout_tier: "M",
      target_width_px: 340,
      content_hash: "7c8e910a",
    },
  },
];
