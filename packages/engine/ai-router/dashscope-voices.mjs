/**
 * Alibaba Cloud Bailian Qwen-Audio-3.1 TTS curated voice catalog, role-play
 * presets, language/dialect hints, and model-voice compatibility validator.
 *
 * Source of truth:
 * https://docs.bailian.console.aliyun.com/zh/model-studio/qwen-audio-tts-voice-list
 */

export const DEFAULT_DASHSCOPE_TTS_MODEL = 'qwen-audio-3.1-tts-flash';
export const DEFAULT_DASHSCOPE_TTS_VOICE = 'xunanchuan_v3.1';

export const DASHSCOPE_TTS_MODELS = Object.freeze([
  Object.freeze({
    id: 'qwen-audio-3.1-tts-flash',
    label: 'Qwen-Audio-3.1 Flash（默认 · 全量磁性/童声/角色/方言音色）',
    tier: 'flash',
    isDefault: true,
    supportsInstruction: true,
    supportsSsml: true,
    supportsWordTimestamps: true,
    supportsLanguageHints: true,
    voiceScope: 'all-v3.1',
  }),
  Object.freeze({
    id: 'qwen-audio-3.1-tts-plus',
    label: 'Qwen-Audio-3.1 Plus（旗舰高保真 · 仅支持 4 个专属旗舰音色或 plus 复刻音色）',
    tier: 'plus',
    isDefault: false,
    supportsInstruction: true,
    supportsSsml: true,
    supportsWordTimestamps: true,
    supportsLanguageHints: false,
    voiceScope: 'plus-only-4',
  }),
]);

export const QWEN_AUDIO_31_PLUS_VOICES = Object.freeze([
  'xunanchuan_v3.1',
  'longanlingxin_v3.1',
  'longanhuan_v3.1',
  'longanfengyue_v3.1',
]);

const PLUS_VOICE_SET = new Set(QWEN_AUDIO_31_PLUS_VOICES);
const DIALECT_VOICE_SET = new Set(QWEN_AUDIO_31_PLUS_VOICES);

export const DASHSCOPE_VOICE_CATEGORIES = Object.freeze([
  Object.freeze({ id: 'magnetic-male', label: '磁性男声', description: '低沉磁性、沉稳真诚与知性质感男声' }),
  Object.freeze({ id: 'magnetic-female', label: '磁性女声', description: '沉稳磁性、电影气声与知性质感女声' }),
  Object.freeze({ id: 'child', label: '儿童声音', description: '全 6 款官方 3.1 男童与女童音色' }),
  Object.freeze({ id: 'roleplay', label: '角色与方言', description: '古风诗仙、高傲角色、少年、东北方言与演绎音色' }),
  Object.freeze({ id: 'english', label: '精品英文', description: '英式与美式原生英文播报音色' }),
]);

/** Curated Qwen-Audio-3.1 system voice catalog (lightweight metadata; any official or cloned voice ID still passes through). */
export const DASHSCOPE_VOICES = Object.freeze([
  // ── 磁性男声 ────────────────────────────────────────────────────────────
  Object.freeze({
    id: 'xunanchuan_v3.1',
    name: '许南川',
    category: 'magnetic-male',
    gender: 'male',
    traits: ['磁性', '真诚', '故事感'],
    scenes: ['纪录片旁白', '深度讲解', '多方言演绎'],
    models: ['qwen-audio-3.1-tts-flash', 'qwen-audio-3.1-tts-plus'],
    languages: ['zh', 'en', 'dialects', 'multilingual'],
    supportsLanguageHints: true,
    recommended: true,
    isDefault: true,
  }),
  Object.freeze({
    id: 'longshu_v3.1',
    name: '龙书',
    category: 'magnetic-male',
    gender: 'male',
    traits: ['沉稳', '磁性'],
    scenes: ['新闻播报', '科技专栏', '纪录片解说'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
    recommended: true,
  }),
  Object.freeze({
    id: 'longxiaocheng_v3.1',
    name: '龙小诚',
    category: 'magnetic-male',
    gender: 'male',
    traits: ['磁性', '低音'],
    scenes: ['电影感独白', '深沉旁白', '深夜电台'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
    recommended: true,
  }),
  Object.freeze({
    id: 'longtian_v3.1',
    name: '龙天',
    category: 'magnetic-male',
    gender: 'male',
    traits: ['磁性', '理智'],
    scenes: ['商业分析', '架构讲解', '理性对话'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
    recommended: true,
  }),
  Object.freeze({
    id: 'longcheng_v3.1',
    name: '龙橙',
    category: 'magnetic-male',
    gender: 'male',
    traits: ['智慧', '磁性'],
    scenes: ['知识科普', '观点评论', '对谈主理人'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
  }),
  Object.freeze({
    id: 'longsanshu_v3.1',
    name: '龙三叔',
    category: 'magnetic-male',
    gender: 'male',
    traits: ['沉稳', '质感男'],
    scenes: ['有声书', '纪实长叙', '人物传记'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
    recommended: true,
  }),
  Object.freeze({
    id: 'longanzhi_v3.1',
    name: '龙安智',
    category: 'magnetic-male',
    gender: 'male',
    traits: ['睿智', '轻熟男'],
    scenes: ['产品发布', '对话讲解', '播客主讲'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
  }),
  Object.freeze({
    id: 'longjin_v3.1',
    name: '龙津',
    category: 'magnetic-male',
    gender: 'male',
    traits: ['优雅', '温润'],
    scenes: ['诗词朗诵', '人文地理', '文化专题'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
  }),
  Object.freeze({
    id: 'longshuo_v3.1',
    name: '龙硕',
    category: 'magnetic-male',
    gender: 'male',
    traits: ['博才', '干练'],
    scenes: ['新闻播报', '行业快评', '财经分析'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
  }),
  Object.freeze({
    id: 'anmingyuan_v3.1',
    name: '安明远',
    category: 'magnetic-male',
    gender: 'male',
    traits: ['清亮', '自然'],
    scenes: ['产品演示', '有声书', '自然旁白'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
  }),

  // ── 磁性与质感女声 ──────────────────────────────────────────────────────
  Object.freeze({
    id: 'xuyanchu_v3.1',
    name: '许言初',
    category: 'magnetic-female',
    gender: 'female',
    traits: ['沉稳', '磁性'],
    scenes: ['高端解说', '新闻播报', '有声书'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
    recommended: true,
  }),
  Object.freeze({
    id: 'longxiaobai_v3.1',
    name: '龙小白',
    category: 'magnetic-female',
    gender: 'female',
    traits: ['磁性', '质感'],
    scenes: ['知识科普', '专业播报', '品牌宣传'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
    recommended: true,
  }),
  Object.freeze({
    id: 'longyue_v3.1',
    name: '龙悦',
    category: 'magnetic-female',
    gender: 'female',
    traits: ['温暖', '磁性'],
    scenes: ['故事叙述', '有声书', '情感专题'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
    recommended: true,
  }),
  Object.freeze({
    id: 'baianran_v3.1',
    name: '白安然',
    category: 'magnetic-female',
    gender: 'female',
    traits: ['低沉', '浑厚', '气声'],
    scenes: ['电影感旁白', '配音讲解', '深度纪实'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
    recommended: true,
  }),
  Object.freeze({
    id: 'loongbella_v3.1',
    name: 'Bella',
    category: 'magnetic-female',
    gender: 'female',
    traits: ['干练', '磁性', '知性'],
    scenes: ['中英双语', '科技发布', '新闻播报'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh', 'en'],
    supportsLanguageHints: false,
    recommended: true,
  }),
  Object.freeze({
    id: 'xuyuyuan_v3.1',
    name: '许玉远',
    category: 'magnetic-female',
    gender: 'female',
    traits: ['知性', '成熟', '质感'],
    scenes: ['专题旁白', '新闻播报', '商业解说'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
  }),
  Object.freeze({
    id: 'longjing_v3.1',
    name: '龙婧',
    category: 'magnetic-female',
    gender: 'female',
    traits: ['质感', '沉稳'],
    scenes: ['资讯播报', '深度评测', '行业解读'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
  }),
  Object.freeze({
    id: 'longanlingxin_v3.1',
    name: '龙安灵心',
    category: 'magnetic-female',
    gender: 'female',
    traits: ['温柔', '守候'],
    scenes: ['治愈叙述', '多方言演绎', '旗舰陪伴'],
    models: ['qwen-audio-3.1-tts-flash', 'qwen-audio-3.1-tts-plus'],
    languages: ['zh', 'en', 'dialects', 'multilingual'],
    supportsLanguageHints: true,
    recommended: true,
  }),
  Object.freeze({
    id: 'longanfengyue_v3.1',
    name: '龙安风悦',
    category: 'magnetic-female',
    gender: 'female',
    traits: ['自然', '温润'],
    scenes: ['生活叙事', '日常对话', '多方言演绎'],
    models: ['qwen-audio-3.1-tts-flash', 'qwen-audio-3.1-tts-plus'],
    languages: ['zh', 'en', 'dialects', 'multilingual'],
    supportsLanguageHints: true,
  }),
  Object.freeze({
    id: 'longanhuan_v3.1',
    name: '龙安欢',
    category: 'magnetic-female',
    gender: 'female',
    traits: ['欢快', '活力'],
    scenes: ['轻快开场', '互动对话', '多方言演绎'],
    models: ['qwen-audio-3.1-tts-flash', 'qwen-audio-3.1-tts-plus'],
    languages: ['zh', 'en', 'dialects', 'multilingual'],
    supportsLanguageHints: true,
  }),
  Object.freeze({
    id: 'guyunshu_v3.1',
    name: '顾云舒',
    category: 'magnetic-female',
    gender: 'female',
    traits: ['成熟', '稳重'],
    scenes: ['音乐电台', '有声书', '温暖旁白'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
  }),
  Object.freeze({
    id: 'loongstella_v3.1',
    name: 'Stella',
    category: 'magnetic-female',
    gender: 'female',
    traits: ['飒爽', '利落'],
    scenes: ['快节奏科技', '新闻播报', '强势角色'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
  }),
  Object.freeze({
    id: 'wenhuaiqing_v3.1',
    name: '温怀清',
    category: 'magnetic-female',
    gender: 'female',
    traits: ['清亮', '柔和'],
    scenes: ['儿童故事姐姐', '绘本讲解', '科普旁白'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
  }),

  // ── 儿童声音（全 6 款）──────────────────────────────────────────────────
  Object.freeze({
    id: 'longke_v3.1',
    name: '龙可',
    category: 'child',
    gender: 'child',
    traits: ['懵懂', '童声'],
    scenes: ['启蒙问答', '萌趣提问', '儿童角色'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
    recommended: true,
  }),
  Object.freeze({
    id: 'longjielidou_v3.1',
    name: '龙杰力豆',
    category: 'child',
    gender: 'child-male',
    traits: ['天真', '男童音'],
    scenes: ['好奇提问', '儿童陪伴', '亲子对话'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
    recommended: true,
  }),
  Object.freeze({
    id: 'longniuniu_v3.1',
    name: '龙牛牛',
    category: 'child',
    gender: 'child-male',
    traits: ['阳光', '男童声'],
    scenes: ['儿童有声书', '少儿科普', '故事搭档'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
    recommended: true,
  }),
  Object.freeze({
    id: 'longshanshan_v3.1',
    name: '龙闪闪',
    category: 'child',
    gender: 'child-male',
    traits: ['戏剧化', '童声'],
    scenes: ['绘本剧场', '动画配音', '夸张童声'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
  }),
  Object.freeze({
    id: 'longling_v3.1',
    name: '龙铃',
    category: 'child',
    gender: 'child-female',
    traits: ['稚气', '女童声'],
    scenes: ['女童问答', '可爱角色', '绘本对话'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
    recommended: true,
  }),
  Object.freeze({
    id: 'longpaopao_v3.1',
    name: '龙泡泡',
    category: 'child',
    gender: 'child-female',
    traits: ['软萌', '飞天泡泡音'],
    scenes: ['儿童陪伴', '童话精灵', '萌娃角色'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
  }),

  // ── 特色角色与方言音色 ──────────────────────────────────────────────────
  Object.freeze({
    id: 'libai_v3.1',
    name: '李白',
    category: 'roleplay',
    gender: 'male',
    traits: ['古代诗仙', '豪迈'],
    scenes: ['古风演绎', '诗词朗诵', '历史穿越'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
    recommended: true,
  }),
  Object.freeze({
    id: 'longanyuanfei_v3.1',
    name: '龙安元妃',
    category: 'roleplay',
    gender: 'female',
    traits: ['高傲', '妃子音'],
    scenes: ['古风宫廷', '戏剧反派', '角色演绎'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
    recommended: true,
  }),
  Object.freeze({
    id: 'longhuohuo_v3.1',
    name: '龙火火',
    category: 'roleplay',
    gender: 'male',
    traits: ['顽皮', '少年音'],
    scenes: ['动漫角色', '游戏配音', '热血少年'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
    recommended: true,
  }),
  Object.freeze({
    id: 'longlaotie_v3.1',
    name: '龙老铁',
    category: 'roleplay',
    gender: 'male',
    traits: ['东北', '直率'],
    scenes: ['东北方言', '接地气吐槽', '喜剧角色'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh-ne'],
    supportsLanguageHints: false,
  }),
  Object.freeze({
    id: 'longanyang_v3.1',
    name: '龙安洋',
    category: 'roleplay',
    gender: 'male',
    traits: ['阳光', '大男孩'],
    scenes: ['青春对话', 'Vlog 搭档', '校园角色'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
  }),
  Object.freeze({
    id: 'longanchong_v3.1',
    name: '龙安冲',
    category: 'roleplay',
    gender: 'male',
    traits: ['激情', '推销男'],
    scenes: ['直播带货', '高能开场', '创意广告'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
  }),
  Object.freeze({
    id: 'longmiao_v3.1',
    name: '龙妙',
    category: 'roleplay',
    gender: 'female',
    traits: ['抑扬顿挫', '说书感'],
    scenes: ['悬疑故事', '评书演绎', '有声书'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
  }),
  Object.freeze({
    id: 'longyuan_v3.1',
    name: '龙媛',
    category: 'roleplay',
    gender: 'female',
    traits: ['温暖', '治愈'],
    scenes: ['情感独白', '散文朗读', '治愈故事'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['zh'],
    supportsLanguageHints: false,
  }),

  // ── 精品英文音色 ────────────────────────────────────────────────────────
  Object.freeze({
    id: 'Eric_v3.1',
    name: 'Eric',
    category: 'english',
    gender: 'male',
    traits: ['英式男声', '沉稳'],
    scenes: ['English Documentary', 'Brand Film'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['en'],
    supportsLanguageHints: false,
    recommended: true,
  }),
  Object.freeze({
    id: 'Emily_v3.1',
    name: 'Emily',
    category: 'english',
    gender: 'female',
    traits: ['英式女声', '优雅'],
    scenes: ['English Narration', 'Editorial'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['en'],
    supportsLanguageHints: false,
    recommended: true,
  }),
  Object.freeze({
    id: 'Brian_v3.1',
    name: 'Brian',
    category: 'english',
    gender: 'male',
    traits: ['美式男声', '质感'],
    scenes: ['Product Launch', 'Tech Demo'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['en'],
    supportsLanguageHints: false,
  }),
  Object.freeze({
    id: 'Ava_v3.1',
    name: 'Ava',
    category: 'english',
    gender: 'female',
    traits: ['美式女声', '知性'],
    scenes: ['SaaS Explainer', 'Keynote'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['en'],
    supportsLanguageHints: false,
  }),
  Object.freeze({
    id: 'David_v3.1',
    name: 'David',
    category: 'english',
    gender: 'male',
    traits: ['美式男声', '播音'],
    scenes: ['Documentary', 'Explainer'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['en'],
    supportsLanguageHints: false,
  }),
  Object.freeze({
    id: 'Luna_v3.1',
    name: 'Luna',
    category: 'english',
    gender: 'female',
    traits: ['英式女声', '轻柔'],
    scenes: ['Storytelling', 'Brand Film'],
    models: ['qwen-audio-3.1-tts-flash'],
    languages: ['en'],
    supportsLanguageHints: false,
  }),
]);

/**
 * Additional official qwen-audio-3.1-tts-flash system voices not listed in the
 * curated top-40 roster above, tracked here so we can catch `plus` model
 * mismatches reliably while still allowing arbitrary custom/cloned plus voices.
 */
const EXTRA_FLASH_ONLY_V31_VOICES = new Set([
  'yuxiaoyun_v3.1', 'qiaoxiaojiao_v3.1', 'xiaxiaochen_v3.1', 'anxiaolan_v3.1',
  'xieshurou_v3.1', 'baiqinglan_v3.1', 'anruorou_v3.1', 'wenhuaizhi_v3.1',
  'xiaoxingzhi_v3.1', 'huozhuoshi_v3.1', 'yeqinghe_v3.1', 'yunhuanhuan_v3.1',
  'xuxiaoqiao_v3.1', 'yezhiqing_v3.1', 'andi_v3.1', 'anyuqing_v3.1',
  'linxiaoling_v3.1', 'longfeifei_v3.1', 'longqiang_v3.1', 'longyan_v3.1',
  'longshao_v3.1', 'longze_v3.1', 'longhao_v3.1', 'longnan_v3.1',
  'Luca_v3.1', 'Abby_v3.1', 'Annie_v3.1', 'Beth_v3.1', 'Betty_v3.1',
  'Cally_v3.1', 'Cindy_v3.1', 'Donna_v3.1', 'Andy_v3.1',
  'longanlingxi_v3.1', 'longyingtao_v3.1', 'longanya_v3.1', 'longwan_v3.1',
  'longxing_v3.1', 'longhua_v3.1', 'longhan_v3.1', 'longzhe_v3.1',
  'longanli_v3.1', 'longanwen_v3.1', 'longanlang_v3.1', 'longxiaoxia_v3.1',
]);

const VOICE_BY_ID = new Map(DASHSCOPE_VOICES.map((voice) => [voice.id, voice]));
const FLASH_ONLY_V31_SET = new Set([
  ...DASHSCOPE_VOICES.filter((voice) => !voice.models.includes('qwen-audio-3.1-tts-plus')).map((voice) => voice.id),
  ...EXTRA_FLASH_ONLY_V31_VOICES,
]);

/** Official Bailian `language_hints` codes (one code per synthesis request). */
export const DASHSCOPE_LANGUAGE_HINTS = Object.freeze([
  // Dialects (20)
  Object.freeze({ code: 'zh-yue', label: '广东话（粤语）', kind: 'dialect' }),
  Object.freeze({ code: 'zh-sh', label: '上海话', kind: 'dialect' }),
  Object.freeze({ code: 'zh-ne', label: '东北话', kind: 'dialect' }),
  Object.freeze({ code: 'zh-cq', label: '重庆话', kind: 'dialect' }),
  Object.freeze({ code: 'zh-sc', label: '四川话', kind: 'dialect' }),
  Object.freeze({ code: 'zh-sx', label: '陕西话', kind: 'dialect' }),
  Object.freeze({ code: 'zh-yn', label: '云南话', kind: 'dialect' }),
  Object.freeze({ code: 'zh-nb', label: '宁波话', kind: 'dialect' }),
  Object.freeze({ code: 'zh-gs', label: '甘肃话', kind: 'dialect' }),
  Object.freeze({ code: 'zh-gz', label: '贵州话', kind: 'dialect' }),
  Object.freeze({ code: 'zh-ha', label: '河南话', kind: 'dialect' }),
  Object.freeze({ code: 'zh-he', label: '河北话', kind: 'dialect' }),
  Object.freeze({ code: 'zh-hb', label: '湖北话', kind: 'dialect' }),
  Object.freeze({ code: 'zh-hn', label: '湖南话', kind: 'dialect' }),
  Object.freeze({ code: 'zh-nx', label: '宁夏话', kind: 'dialect' }),
  Object.freeze({ code: 'zh-shan', label: '山西话', kind: 'dialect' }),
  Object.freeze({ code: 'zh-sd', label: '山东话', kind: 'dialect' }),
  Object.freeze({ code: 'zh-qd', label: '青岛话', kind: 'dialect' }),
  Object.freeze({ code: 'zh-jx', label: '江西话', kind: 'dialect' }),
  Object.freeze({ code: 'zh-zj', label: '浙江话', kind: 'dialect' }),
  // Languages (14 + other)
  Object.freeze({ code: 'ja', label: '日语', kind: 'language' }),
  Object.freeze({ code: 'ko', label: '韩语', kind: 'language' }),
  Object.freeze({ code: 'fr', label: '法语', kind: 'language' }),
  Object.freeze({ code: 'de', label: '德语', kind: 'language' }),
  Object.freeze({ code: 'pt', label: '葡萄牙语', kind: 'language' }),
  Object.freeze({ code: 'it', label: '意大利语', kind: 'language' }),
  Object.freeze({ code: 'vi', label: '越南语', kind: 'language' }),
  Object.freeze({ code: 'id', label: '印度尼西亚语', kind: 'language' }),
  Object.freeze({ code: 'ar', label: '阿拉伯语', kind: 'language' }),
  Object.freeze({ code: 'es', label: '西班牙语', kind: 'language' }),
  Object.freeze({ code: 'ms', label: '马来语', kind: 'language' }),
  Object.freeze({ code: 'ru', label: '俄语', kind: 'language' }),
  Object.freeze({ code: 'th', label: '泰语', kind: 'language' }),
  Object.freeze({ code: 'tl', label: '菲律宾语', kind: 'language' }),
  Object.freeze({ code: 'other', label: '其他语种/方言', kind: 'other' }),
]);

const VALID_LANGUAGE_HINT_RE = /^[a-z]{2,8}(?:-[a-z0-9]{2,8})?$/i;

/** Ready-to-use role-playing instruction templates paired with recommended v3.1 voices. */
export const DASHSCOPE_ROLE_PRESETS = Object.freeze([
  Object.freeze({
    id: 'magnetic-documentary',
    label: '磁性纪录片男主',
    category: 'magnetic-male',
    defaultVoice: 'xunanchuan_v3.1',
    defaultSpeed: 1.0,
    instruction: '用低沉磁性、克制真诚的纪录片旁白语气讲述，句尾沉稳收束，吐字清晰有画面感。',
    description: '适合高端纪录片、城市地理、人物故事与深度专题',
  }),
  Object.freeze({
    id: 'magnetic-tech-male',
    label: '沉稳科技男解说',
    category: 'magnetic-male',
    defaultVoice: 'longshu_v3.1',
    defaultSpeed: 1.04,
    instruction: '用沉稳磁性、逻辑清晰的科技专栏主讲语气表达，关键概念略作强调，专业克制不浮夸。',
    description: '适合软件演示、架构科普与硬核评测',
  }),
  Object.freeze({
    id: 'deep-cinema-male',
    label: '低音氛围独白男',
    category: 'magnetic-male',
    defaultVoice: 'longxiaocheng_v3.1',
    defaultSpeed: 0.96,
    instruction: '用低沉富有磁性的电影旁白声线缓缓叙述，带有恰到好处的呼吸停顿与情绪张力。',
    description: '适合品牌大片、悬念开场与深夜故事',
  }),
  Object.freeze({
    id: 'magnetic-female-narrator',
    label: '沉稳磁性女解说',
    category: 'magnetic-female',
    defaultVoice: 'xuyanchu_v3.1',
    defaultSpeed: 1.02,
    instruction: '用沉稳磁性、知性从容的女声讲述，节奏稳健，在核心观点处自然提气。',
    description: '适合高端产品解说、财经人文与长视频旁白',
  }),
  Object.freeze({
    id: 'cinema-whisper-female',
    label: '电影感低沉女旁白',
    category: 'magnetic-female',
    defaultVoice: 'baianran_v3.1',
    defaultSpeed: 0.96,
    instruction: '用低沉浑厚、略带柔和气声的电影旁白语气缓缓铺陈，营造克制高级的沉浸氛围。',
    description: '适合视觉散文、建筑美学与电影预告质感',
  }),
  Object.freeze({
    id: 'bilingual-pro-female',
    label: '知性双语女主播',
    category: 'magnetic-female',
    defaultVoice: 'loongbella_v3.1',
    defaultSpeed: 1.05,
    instruction: '用干练磁性、现代感十足的产品发布会女声讲解，中英词汇衔接自然利落。',
    description: '适合中英混排的开发者工具、AI 产品演示',
  }),
  Object.freeze({
    id: 'gentle-companion-female',
    label: '温柔治愈女声',
    category: 'magnetic-female',
    defaultVoice: 'longanlingxin_v3.1',
    defaultSpeed: 0.98,
    instruction: '用温柔清澈、亲切舒缓的陪伴语气娓娓道来，语气轻柔有温度。',
    description: '适合生活方式、心理疗愈与轻故事叙述（兼容 plus）',
  }),
  Object.freeze({
    id: 'curious-child',
    label: '好奇儿童提问',
    category: 'child',
    defaultVoice: 'longjielidou_v3.1',
    defaultSpeed: 1.05,
    instruction: '用天真好奇、略带兴奋和疑惑的儿童语气发问，语调灵动自然。',
    description: '适合“大人解答 + 小朋友提问”科普互动场景',
  }),
  Object.freeze({
    id: 'storybook-child',
    label: '阳光童声故事',
    category: 'child',
    defaultVoice: 'longniuniu_v3.1',
    defaultSpeed: 1.04,
    instruction: '用阳光活泼、富有童趣的儿童口吻讲述，情绪明亮充满想象力。',
    description: '适合少儿科普、绘本故事与动画角色',
  }),
  Object.freeze({
    id: 'cute-girl-child',
    label: '稚气女童角色',
    category: 'child',
    defaultVoice: 'longling_v3.1',
    defaultSpeed: 1.04,
    instruction: '用软萌稚气、率真可爱的女童语气表达，自然生动不做作。',
    description: '适合萌趣问答、亲子故事女童角色',
  }),
  Object.freeze({
    id: 'ancient-poet',
    label: '古风诗仙角色',
    category: 'roleplay',
    defaultVoice: 'libai_v3.1',
    defaultSpeed: 0.96,
    instruction: '用豪迈洒脱、抑扬顿挫的古代文人诗仙口吻吟诵与对答，气韵悠长。',
    description: '适合历史人物穿越、古诗词讲解与文化短片',
  }),
  Object.freeze({
    id: 'dramatic-character',
    label: '高傲戏剧角色',
    category: 'roleplay',
    defaultVoice: 'longanyuanfei_v3.1',
    defaultSpeed: 1.0,
    instruction: '用高傲冷艳、极具戏剧张力的台词口吻演绎，重音分明有戏感。',
    description: '适合剧情短剧、反差喜剧与宫廷/动漫角色',
  }),
  Object.freeze({
    id: 'energetic-youth',
    label: '顽皮少年角色',
    category: 'roleplay',
    defaultVoice: 'longhuohuo_v3.1',
    defaultSpeed: 1.08,
    instruction: '用顽皮机灵、精力充沛的少年角色语气说话，节奏明快富有表现力。',
    description: '适合二次元、游戏实况与互动剧情',
  }),
  Object.freeze({
    id: 'dialect-storyteller',
    label: '方言闲聊演绎',
    category: 'roleplay',
    defaultVoice: 'xunanchuan_v3.1',
    defaultSpeed: 1.02,
    instruction: '用轻松自然、接地气的聊天口吻娓娓道来，生动幽默有烟火气。',
    description: '搭配 languageHints 方言参数使用（不写具体方言名，避免与 language_hints 冲突）',
  }),
]);

const ROLE_PRESET_BY_ID = new Map(DASHSCOPE_ROLE_PRESETS.map((preset) => [preset.id, preset]));

export function getDashScopeVoice(voiceId) {
  return VOICE_BY_ID.get(String(voiceId || '').trim()) || null;
}

export function getDashScopeRolePreset(presetId) {
  return ROLE_PRESET_BY_ID.get(String(presetId || '').trim()) || null;
}

export function listDashScopeVoices({ category, model, gender, supportsLanguageHints } = {}) {
  return DASHSCOPE_VOICES.filter((voice) => {
    if (category && voice.category !== category) return false;
    if (model && !voice.models.includes(model)) return false;
    if (gender && voice.gender !== gender) return false;
    if (supportsLanguageHints === true && !voice.supportsLanguageHints) return false;
    return true;
  });
}

export function getDashScopeVoiceCatalog() {
  return {
    defaultModel: DEFAULT_DASHSCOPE_TTS_MODEL,
    defaultVoice: DEFAULT_DASHSCOPE_TTS_VOICE,
    plusVoices: [...QWEN_AUDIO_31_PLUS_VOICES],
    models: DASHSCOPE_TTS_MODELS.map((m) => ({ ...m })),
    categories: DASHSCOPE_VOICE_CATEGORIES.map((c) => ({ ...c })),
    voices: DASHSCOPE_VOICES.map((v) => ({ ...v, traits: [...v.traits], scenes: [...v.scenes], models: [...v.models], languages: [...v.languages] })),
    rolePresets: DASHSCOPE_ROLE_PRESETS.map((r) => ({ ...r })),
    languageHints: DASHSCOPE_LANGUAGE_HINTS.map((h) => ({ ...h })),
  };
}

/**
 * Normalize Bailian `language_hints` to at most ONE code (official Bailian rule:
 * pass an array with a single code; omit for standard Mandarin/English).
 */
export function normalizeLanguageHints(input) {
  const list = Array.isArray(input) ? input : (typeof input === 'string' && input.trim() ? [input] : []);
  for (const raw of list) {
    const code = String(raw ?? '').trim().toLowerCase();
    if (!code) continue;
    if (!VALID_LANGUAGE_HINT_RE.test(code)) {
      throw new Error(`Invalid Bailian language_hints code "${raw}". Example values: zh-sh, zh-yue, zh-ne, ja, ko, fr.`);
    }
    return [code];
  }
  return [];
}

/** Combine an optional rolePreset template with custom instruction text cleanly. */
export function resolveDashScopeInstructions({ rolePreset = '', instructions = '' } = {}) {
  const preset = getDashScopeRolePreset(rolePreset);
  const base = preset?.instruction ? preset.instruction.trim() : '';
  const extra = String(instructions ?? '').trim();
  if (base && extra) {
    return extra.includes(base) ? extra : `${base} ${extra}`;
  }
  return extra || base;
}

/**
 * Validate Qwen-Audio-3.1 model <-> voice compatibility before opening a
 * DashScope WebSocket, preventing opaque `Engine error [411]` failures.
 *
 * Unknown/custom voice IDs (e.g. Bailian voice cloning or future official
 * voices) are passed through without false positives.
 */
export function validateDashScopeModelVoice(model, voice, { languageHints = [] } = {}) {
  const resolvedModel = String(model || DEFAULT_DASHSCOPE_TTS_MODEL).trim();
  const resolvedVoice = String(voice || DEFAULT_DASHSCOPE_TTS_VOICE).trim();
  const normalizedHints = normalizeLanguageHints(languageHints);
  const warnings = [];

  if (resolvedModel === 'qwen-audio-3.1-tts-plus') {
    const isKnownFlashOnly = FLASH_ONLY_V31_SET.has(resolvedVoice) || /^qwen-audio-3\.1-tts-flash-/i.test(resolvedVoice);
    if (isKnownFlashOnly && !PLUS_VOICE_SET.has(resolvedVoice)) {
      throw new Error(
        `Voice "${resolvedVoice}" only supports qwen-audio-3.1-tts-flash and cannot be used with qwen-audio-3.1-tts-plus `
        + `(Bailian returns Engine error 411). Switch model to "qwen-audio-3.1-tts-flash", or pick one of the 4 flagship plus voices: ${QWEN_AUDIO_31_PLUS_VOICES.join(', ')}.`,
      );
    }
  }

  if (normalizedHints.length > 0 && resolvedModel === 'qwen-audio-3.1-tts-flash') {
    const known = getDashScopeVoice(resolvedVoice);
    if (known && !DIALECT_VOICE_SET.has(resolvedVoice)) {
      warnings.push(
        `Voice "${resolvedVoice}" (${known.name}) is not one of the 4 official multilingual/dialect voices (${QWEN_AUDIO_31_PLUS_VOICES.join(', ')}); language_hints=${JSON.stringify(normalizedHints)} may be ignored.`,
      );
    }
  }

  return {
    model: resolvedModel,
    voice: resolvedVoice,
    languageHints: normalizedHints,
    warnings,
  };
}
