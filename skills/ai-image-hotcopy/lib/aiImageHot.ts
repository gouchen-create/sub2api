/*
 * 本文件是 `frontend/src/api/aiImageHot.ts` 的原样副本（2026-11-10 复制），
 * 目的是让技能包在**只有技能目录**的机器上也能跑（不依赖整个仓库）。
 * 与原文件的唯一差别：相对 import 补上了 `.ts` 扩展名（Node 直接运行 TS 需要显式扩展名）。
 * 同步方式：整文件重新复制，然后补扩展名。改逻辑请改原文件，不要只改这里。
 */
/**
 * 爆款复刻：**逐张拆解参考图，一图一脚本**。
 *
 * 【2026-10-19 主人推翻了原来的做法】
 *   原话：「爆款复刻现在不能有套图的脚本，不能有任何的默认脚本，
 *   脚本必须来自与放入的图片的解析处理来的脚本，同时图片中的产品的所有信息
 *   都替换为本产品的信息且信息的位置不能变。生图的数量必须以放入的参考图的数量一样。」
 *
 * 于是删掉了这些**默认脚本**（它们跟放进去的图无关，等于凭空生成一套 Ozon 八股）：
 *   - `buildHotScript()`（AIDA 八张）
 *   - `buildHotExtraCards()`（额外四张：多角度 / 细节 / 使用 / FAQ）
 *   - `HOT_DEFAULTS`（写死的价格 `1990₽`、`已售 10 万+`、`7 天无理由`）
 *   - 九维度版式投票（`HOT_STYLE_DIMENSIONS` + `mergeStyleSamples`）——
 *     它把多张图**合并成一段文字描述**，结果是「几张图长得一样」，
 *     而且合并之后就说不清哪张图对应哪张出图了。
 *
 * 现在的做法：
 *   ① 每张参考图**单独**送一次视觉模型，同时把**我们自己的商品图**一起送过去；
 *   ② 模型返回这张图的**分块版式**（从上到下：区块位置 / 类型 / 字号样式 / 占比），
 *      并且**顺手把每一块的文案改写成我们商品的说法**（`text_ru`），
 *      原始文案放在 `source_ru` 里只作长度和位置的参照；
 *   ③ 一块参考图 = 一张脚本 = 一张出图。三张参考图就是三张脚本、三张图。
 *
 * 这样「脚本来自图片解析」「信息位置不变」「数量等于参考图数量」三条同时满足。
 */
import {
  FRAMING_SAFE_AREA,
  FRAMING_SAFE_AREA_EN,
  buildProductPalette,
  describeHumanScale,
  parseSizeCm,
} from './aiImagePrompts.ts'
import type { OzonScriptCard } from './aiImagePrompts.ts'
// 【2026-11-18】文件末尾「结果复核」那一段要用现成的视觉 / 生图客户端。
// gateway.ts 只依赖 node 自带能力和 lessons.ts，不会回头 import 本文件，所以这里不构成循环依赖。
import {
  chat,
  generateImages,
  type GatewayConfig,
  type ImageInput,
} from './gateway.ts'

/** 拆解用温度：要的是稳定复现，不要发挥。 */
export const HOT_LAYOUT_TEMPERATURE = 0.2
/**
 * 视觉请求超时。
 *
 * 【2026-11-17】90 秒 → 45 秒：实测坏模型（gpt-5.6-terra 遇大图）会连超两次、白等 3 分钟；
 * 正常调用 17~24 秒足够，超时就快速切下一个候选模型。
 *
 * 【2026-11-28 真跑后改回 70 秒】45 秒太紧，把**本来能成的图**判死了：
 * 6 张批量里第 1 张（封面，图标多、分区多）就是卡在 45 秒超时，
 * 而同类复杂图的正常耗时能到 50~65 秒 —— 这一刀直接丢掉了一张成品，
 * 还连带触发"串行换模型"又白等一轮。
 * 现在改成 70 秒：正常图 20 秒出，复杂图 60 秒也能收，
 * 真要挂的模型仍然只多等 25 秒（相比白丢一张成品，这 25 秒值得）。
 */
export const HOT_VISION_TIMEOUT_MS = 70000

/**
 * 拆解参考图的提示词。
 *
 * 关键点：同时喂两张图，并且**明确告诉模型哪张是「版式」哪张是「我们的商品」**，
 * 否则模型分不清该抄谁、该换谁。这是「信息位置不变 + 商品换成我们的」的前提。
 *
 * 要求 `text_ru`（给我们的商品重写的俄语）和 `source_ru`（同行原文）分开返回：
 *   - `text_ru` 会用进最终脚本，也就是会印在图上；
 *   - `source_ru` 只用来告诉生图模型「这一块大概多长、在哪个位置」，不会原样发出去。
 */
export const HOT_LAYOUT_PROMPT =
  'Ты топ e-commerce дизайнер на Ozon/Wildberries. На входе ДВЕ картинки:\n' +
  'изображение 1 — карточка конкурента (эталон вёрстки, её вёрстку нужно повторить);\n' +
  'изображение 2 — НАШ товар (именно его нужно вставить вместо товара конкурента).\n' +
  'Разбери вёрстку изображения 1 по блокам и верни СТРОГО JSON без пояснений:\n' +
  '{"canvas":"соотношение сторон, например 3:4","background":"фон: цвет и характер (плоский/градиент/фото)",' +
  '"palette":["#RRGGBB","#RRGGBB"],"product_slot":"где стоит товар: зона кадра, размер в % кадра, ракурс",' +
  '"graphics":"иконки, стрелки, плашки, линии — что именно и где",' +
  '"notes":"другие важные особенности вёрстки",' +
  // 顺手读一下「НАШ товар（изображение 2）」上到底印着什么品牌/字样。
  // 主人 2026-10-26 问「不能识别我放入的产品上的品牌吗」——能，就在同一次请求里读。
  // 背景换色要用的两个字段（2026-10-26 主人：背景要跟我们的商品配色，
  // 但文字/图标/胶囊条保持参考图原样，不做同色化）。
  // 2026-10-27 主人选方案 A：实景照片背景不要换色。
  // 但「背景里就是竞品商品本身」必须换（例如厨房墙面就是竞品瓷砖），所以拆成两个布尔，
  // 由代码判断要不要换色，而不是让模型自己含糊处理。
  // 2026-10-27 主人：「使用类的在背景方面以参考图的背景为主」。
  // 三类商品的背景要求不同，所以先让模型判断这件商品属于哪一类。
  // 这个字段以后也能直接复用到套图的模板判别。
  // 【2026-10-31 主人】爆款复刻不是套图，不能拿套图那八条的要求来管它。
  // 参考图可能只拍了一件商品的一块（材质、结构、工艺），也可能是使用中的场景、尺寸图。
  // 所以先让模型判断「这张图是怎么展示商品的」，代码再按这个判断分支给规则。
  // 【2026-11-18 补三类】枚举从五个扩到八个，并各给一句俄语说明（不写清模型不会用）。
  '"shot":"как именно изображение 1 показывает товар — строго одно из восьми: full | detail | use | scale | set | features | cutaway | twopanel. ' +
  'full — товар ЦЕЛИКОМ в кадре (главное фото); ' +
  'detail — только ОДНА часть товара крупным планом (материал, ткань, шов, фактура, фурнитура, деталь узла), ' +
  'ЦЕЛОГО товара не видно или видно меньше половины; ' +
  'use — товар в использовании: человек сидит/держит, животное лежит, идёт действие; ' +
  'scale — размеры и габариты: линии, стрелки, цифры с см; ' +
  'set — в кадре несколько товаров или комплект; ' +
  'features — карточка ПЕРЕЧИСЛЯЕТ свойства/выгоды товара: список пунктов, иконки с подписями, таблица «что умеет»; ' +
  'cutaway — товар показан В РАЗРЕЗЕ или по слоям: срез, слои, схема устройства, «что внутри»; ' +
  'twopanel — кадр поделён на две части (как правило верх/низ), в каждой своя мини-сцена или до/после",' +
  '"product_cropped":"true или false — товар на изображении 1 ОБРЕЗАН кадром или нет: ' +
  'true, если часть товара уходит за край кадра и её не видно (например только спинка без ножек, ' +
  'макро-фрагмент, ножки обрезаны столом или краем); false, если товар виден ЦЕЛИКОМ, ' +
  'даже если рядом есть размерные линии и подписи",' +
  '"shot_part":"если shot = detail или scale — напиши КОНКРЕТНО, что именно видно в кадре, ' +
  'по-китайски, 2-6 иероглифов: 坐垫面料 / 靠背弧度 / 椅子腿 / 接缝走线 / 底部结构 / 整体尺寸 …",' +
  '"our_shot_part":"какая часть НАШЕГО товара (изображение 2) соответствует этому кадру: тот же узел, если он у нас есть. ' +
  'Если у нашего товара такого узла НЕТ — напиши ближайший по смыслу и чем он отличается. по-китайски, коротко",' +
  '"shot_angle":"ракурс кадра: спереди / сбоку / 45° сверху / сверху / макро в упор",' +
  '"product_class":"одно из трёх: use | decor | storage. ' +
  'use — товар что-то ДЕЛАЕТ или им пользуются, нужен человек/животное/действие ' +
  '(когтеточка, инструмент, техника, мебель, которой сидят/пользуются); ' +
  'decor — товар только СОЗЕРЦАЮТ, им не пользуются (искусственные растения, декор, посуда, светильник); ' +
  'storage — товар что-то ХРАНИТ или ВМЕЩАЕТ (контейнер, органайзер, мусорное ведро, полка, ящик)",' +
  '"bg_is_photo":"true или false — фон это НАСТОЯЩАЯ фотография сцены (окно, мебель, растения, ' +
  'фактура стены, улица), а не однотонная заливка и не градиент",' +
  '"bg_has_competitor_product":"true или false — видно ли НА САМОМ ФОНЕ товар конкурента ' +
  '(например стена выложена его плиткой, на столе стоит его товар, на человеке его одежда)",' +
  '"bg_color_zone":"какая часть фона — это однотонная стена/градиент/крупная заливка (её цвет надо заменить), ' +
  'и есть ли в фоне САМ ТОВАР КОНКУРЕНТА (например стена выложена плиткой конкурента). Если фон — обычное фото ' +
  '(окно, мебель, растения), так и напиши: фото, не перекрашивать",' +
  // 【2026-11-28 修「颜色读错图」】原来只写了一句「главный цвет НАШЕГО товара (изображение 2)」，
  // 实测**稳定读错**：竞品是黑色 EVA 地垫、我们是蓝灰白，三张参考图全都读成 чёрный #1a1a1a。
  // 但单独用一句极简提示词问"两张图各是什么颜色"，模型答得完全正确（黑 / 蓝白灰）——
  // 说明不是模型看不见，而是**在长提示词里被前面大量「изображение 1 是版式参考」的描述带偏了**，
  // 它把「главный цвет」理解成了「这张卡片的主色」而不是「我们那件商品的颜色」。
  //
  // 所以这里把要求写得更硬、更具体，并且**点名两个易混项**（чёрный / 竞品的色）：
  //   · 明确"是 изображение 2 里那件商品本身，不是背景、不是 изображение 1 的货"；
  //   · 明确"如果 изображение 1 的货是黑的、我们的是彩色的，就必须报我们那个彩色"。
  '"our_product_color":"главный цвет ТОВАРА НА ИЗОБРАЖЕНИИ 2 — именно того товара, который мы продаём, ' +
  'НЕ фона и НЕ товара с изображения 1. Внимание: товар на изображении 1 — ЧУЖОЙ (конкурент), ' +
  'его цвет брать НЕЛЬЗЯ. Если товар на изображении 1 чёрный, а наш цветной — верни ЦВЕТНОЙ цвет нашего. ' +
  'По-китайски, 2-4 иероглифа, например 浅棕 / 酒红 / 米白 / 蓝白灰",' +
  '"our_product_color_hex":"главный цвет ТОВАРА НА ИЗОБРАЖЕНИИ 2 (нашего, не конкурента) в формате #RRGGBB. ' +
  'Бери пипеткой с самого товара, не с фона и не с изображения 1",' +
  // 【2026-11-18】材质类别：以前没有这个字段，代码却对**所有商品**拼一段「不许换布料种类」。
  // 实测一件 EVA 泡沫地垫也被要求「去读这块布的织法」——错误先验，会干扰商品本体。
  // 现在先让模型分类，代码再按类别拼对应的一段。
  '"material_class":"материал НАШЕГО товара (изображение 2) — строго одно из: fabric(ткань) | foam | metal | plastic | wood | ceramic | glass | leather | plant | stone | other. Если не видно — other",' +
  '"material_lock":"опиши материал НАШЕГО товара (изображение 2) так, чтобы можно было проверить: тип поверхности, плетение или фактура, блеск (матовый / глянцевый), есть ли ворс, рельеф, ячейки. Только то, что реально видно",' +
  // 【2026-11-18】品类词：文字映射里最容易「串品」的一项（沿用对方的品类名）。
  // 拆解必须在同一次请求里把它读出来，成卡时才有硬规则可写。
  '"our_category":"категория НАШЕГО товара (изображение 2) по-русски, 1-3 слова, например «коврик для фитнеса» / «органайзер для белья». НЕ копируй категорию конкурента, если она другая",' +
  // 【2026-11-28 补短板】跨图人物一致性。
  // 原来只有「参考图有人就必须有人」，没有「几张图里必须是同一个人」——
  // 三张参考图都出现人，成品就是三个不同的人，买家看着就不像同一套东西。
  // 先让模型判断有没有人、并给出可复用的特征描述，成卡时由代码统一下发。
  '"has_person":"true или false — есть ли на изображении 1 человек или животное (люди в кадре, руки, ноги не считаются, если это не модель: рука, держащая товар — это да, человек присутствует)",' +
  '"person_lock":"если has_person = true — опиши человекА на изображении 1 так, чтобы его можно было нарисовать заново и он остался ТЕМ ЖЕ человеком: ' +
  'пол, примерный возраст, цвет и длина волос, причёска, форма лица, тон кожи, телосложение, что надето (стиль и цвета одежды). ' +
  'Пиши ПО-КИТАЙСКИ, коротко, только видимое. Если has_person = false — верни пустую строку",' +
  // 商品主体结构清单（2026-10-27 主人：仿生类改完之后必须和原图主体一致，不许增删）。
  // 只让模型「数」它真看得见的东西；数不清就写大概，不许编。
  '"structure_lock":"опиши СТРУКТУРУ НАШЕГО ТОВАРА (изображение 2) так, чтобы по описанию можно было проверить ' +
  'каждый элемент: сколько стеблей/веток, сколько пучков листьев или цветов, форма и цвет горшка/основания, ' +
  'что ещё входит в комплект. Для растений обязательно посчитай: количество стеблей и примерное количество листьев ' +
  'или листовых пучков. Если точное число не видно — напиши «примерно N» и опиши плотность. НЕ придумывай элементов, ' +
  'которых не видно",' +
  // 【2026-10-31 主人第二次反馈】「产品的靠背形状没完全按图片展示：
  // 我放入的产品靠背是蝴蝶结形状，有的出图变成四四方方的」。
  // 根因：structure_lock 只让模型「数」部件（枝条/叶子/盆），对家具这类商品
  // 完全没约束「外轮廓长什么样」，模型就按最常见的样子简化成方块/整块。
  // 所以单独要一个「外轮廓几何描述」，用于后面写死「轮廓不许改」。
  '"silhouette":"опиши ВНЕШНИЙ КОНТУР нашего товара (изображение 2) ГЕОМЕТРИЧЕСКИ, так чтобы по описанию ' +
  'можно было нарисовать силуэт и проверить совпадение: из скольких частей/лепестков/сегментов состоит, ' +
  'как они стыкуются (есть ли между ними выемка/шов/перехват), какая линия сверху (прямая / дугой / волной), ' +
  'какая линия с боков (прямая / закруглённая / расширяется вверх или вниз), ' +
  'шире всего в каком месте, есть ли сплошная рама или закрытый обод, ' +
  'есть ли подлокотники. Если форма похожа на что-то узнаваемое (бабочка, лепесток, веер, трапеция), так и напиши. ' +
  'Пиши ТОЛЬКО то, что видно на фото. Это описание будет использовано как «форму менять нельзя»",' +
  '"our_brand":"что за бренд/логотип/надпись видно НА НАШЕМ ТОВАРЕ (изображение 2): сам текст как есть. ' +
  'Если на товаре и на фото нашего товара никаких брендов/логотипов/водяных знаков не видно — верни пустую строку. ' +
  'Не придумывай бренд, которого не видно",' +
  '"forbidden_marks":"перечисли через ; всё, по чему можно узнать ТОВАР ИЛИ МАГАЗИН КОНКУРЕНТА и что переносить НЕЛЬЗЯ: ' +
  'бренд, логотип, название магазина, водяные знаки, штрихкоды, артикулы, а также надписи/тиснение/бирки/уникальный узор НА САМОМ ТОВАРЕ — и где именно они стоят",' +
  '"blocks":[{"zone":"top|upper|middle|lower|bottom",' +
  '"kind":"headline|subline|badge|icon-row|text|label|cta|product|footer",' +
  '"style":"размер/жирность/цвет/выравнивание/в сколько строк","size_pct":12,' +
  '"source_ru":"текст конкурента ДОСЛОВНО","text_ru":"НОВЫЙ текст по-русски для НАШЕГО товара"}]}\n' +
  'Правила:\n' +
  '- Порядок blocks — строго сверху вниз, как на изображении 1.\n' +
  '- shot определяй ТОЛЬКО по тому, что реально видно на изображении 1. Не подставляй «обычно у таких карточек бывает». ' +
  'Если товара в кадре нет вообще (только текст и иконки) — верни shot = full и опиши это в notes.\n' +
  '- Если на изображении 1 товар виден частично (обрезка, макро, только узел) — shot = detail, ' +
  'и НЕ описывай в blocks несуществующие блоки целого товара.\n' +
  '- Изображение 1 часто бывает СКРИНШОТОМ из маркетплейса или браузера: в нём есть служебные элементы — ' +
  'бейдж «похожие товары» в углу, панель инструментов, кнопки «скачать картинку», подписи с размером файла, ' +
  'курсоры, выделения. Это НЕ часть дизайна карточки: в blocks их не включай, и в forbidden_marks перечисли их.\n' +
  '- our_shot_part заполняй по ВТОРОМУ изображению. Если у нашего товара того же узла нет ' +
  '(например у конкурента подлокотники, а у нашего их нет) — так и напиши: чего нет и что вместо этого показывать.\n' +
  '- size_pct — примерная доля высоты кадра, которую занимает блок (сумма всех ≈ 100).\n' +
  '- source_ru — дословно с изображения 1, нужен только как ориентир по длине и позиции.\n' +
  // 【2026-10-31 这批真图暴露的坑】对手写「мягкие подлокотники」（软扶手），
  // 而我们的椅子根本没有扶手；对手写「ткань ВЕЛЮР」（天鹅绒），我们的是科技布。
  // 拆解如果只是「保持长度和风格」，模型会把对方商品的部件/材质原样留在文案里，
  // 结果成品上写着「软扶手」而画面里没有扶手 —— 买家一眼看出假。
  '- text_ru НИКОГДА не упоминай детали и материалы, которых у НАШЕГО товара НЕТ ' +
  '(например «подлокотники», если у нашего товара их нет; «велюр», если у нас другая ткань). ' +
  'Замени их на то, что у нашего товара реально есть (спинка, сиденье, ножки, обивка, подушка), ' +
  'или на общую выгоду, если соответствия нет.\n' +
  '- text_ru — перепиши под НАШ товар (изображение 2), сохранив примерно ту же длину и стиль; ' +
  'если блок не про товар (например «спасибо за покупку»), сохрани смысл, но не копируй бренд конкурента.\n' +
  '- ВЕСЬ текст на карточке — только по-русски. Никогда не пиши по-китайски.\n' +
  // 【2026-10-31 实测】没有底色的自由文字块最容易跑出画面。所以在拆解阶段就要求
  // 把「这块有没有底色」写清楚，出图时才知道哪些块必须额外保证不出框。
  '- В поле style дополнительно укажи, есть ли у блока своя подложка/плашка (есть подложка / без подложки). ' +
  'Блоки БЕЗ подложки (просто текст поверх фото) особенно важно держать внутри кадра целиком.\n' +
  '- Не выдумывай блоков, которых нет на изображении 1, и не пропускай существующие.\n' +
  '- Не копируй название бренда, логотип, название магазина и водяные знаки конкурента.\n' +
  '- structure_lock заполняй по ВТОРОМУ изображению (наш товар), а не по карточке конкурента. ' +
  '- Это описание будет использовано как «что нельзя менять»: если перечислишь лишнее, модель нарисует лишнее. ' +
  'Поэтому пиши только то, что реально видно.' +
  '- our_brand бери ТОЛЬКО со второго изображения (наш товар). Никогда не подставляй туда бренд конкурента. ' +
  // 【2026-11-18】以前这里是「读到什么就原样返回」，而代码还会拿它当成品品牌预填 →
  // 拿供应商白牌图时，对方的 logo / 水印会被画进我们的成品。现在降级为**只给人工核对**。
  '- Если на нашем товаре виден водяной знак / логотип / штрихкод поставщика или магазина — всё равно верни его ' +
  'в our_brand как есть, но ТОЛЬКО для проверки человеком: переносить этот знак в готовую картинку НЕЛЬЗЯ.' +
  '- В forbidden_marks обязательно перечисли ВСЁ, что выдаёт товар конкурента: логотип на самом товаре, ' +
  'выдавленную надпись, бирку, характерный узор, артикул, водяной знак — и укажи зону, где это стоит.'

/**
 * 参考图「怎么展示商品」的五种方式。
 *
 * 这个字段决定后面拼哪套规则 —— 这是爆款复刻**自己**的分类，
 * 不是套图那八张脚本（主图/痛点/场景/细节×3/尺寸/售后）的分类。
 * 两者只是碰巧都跟商品有关，要求不能互相套。
 */
// 【2026-11-18 补三类】豆包清单里还有「卖点列表 / 剖面原理 / 上下两格」，
// 以前这三种只能落到 full（整件商品），规则给错 → 版式就画不对。
export type HotShotKind =
  | 'full' | 'detail' | 'use' | 'scale' | 'set'
  | 'features' | 'cutaway' | 'twopanel'
  | ''

/** 展示方式的中文说法（界面显示用）。 */
export const SHOT_LABELS: Record<string, string> = {
  full: '整件商品',
  detail: '局部特写',
  use: '使用场景',
  scale: '尺寸规格',
  set: '套装 / 组合',
  features: '卖点列表',
  cutaway: '剖面 / 分层原理',
  twopanel: '上下两格',
}

/** 一个版式区块（参考图上从上到下的一块内容）。 */
export interface HotLayoutBlock {
  /** 在画面里的纵向位置：top / upper / middle / lower / bottom */
  zone: string
  /** 这一块是什么：headline / subline / badge / icon-row / text / label / cta / product / footer */
  kind: string
  /** 字号、粗细、颜色、对齐、占几行 */
  style: string
  /** 占画面高度的百分比（估的） */
  sizePct: number
  /** 同行原图上那块文字，只作长度和位置的参照 */
  sourceRu: string
  /** **给我们商品重写的俄语**，这一段才是最终要印在图上、会写进脚本里的字 */
  textRu: string
}

/** 一张参考图拆出来的完整版式。 */
export interface HotLayout {
  /** 第几张参考图（从 1 开始），也决定它是第几张出图 */
  index: number
  canvas: string
  background: string
  palette: string[]
  productSlot: string
  graphics: string
  notes: string
  /**
   * 参考图上「能认出对方商品/店铺」的东西（品牌、logo、水印、商品上的印字、吊牌…），
   * 以及它们所在的位置。
   *
   * 【2026-10-26 主人】「消除产品的特有信息是必须的」——
   * 光靠一句「别抄品牌」不够，必须先把**具体是哪几处**列出来，再逐条要求清掉。
   */
  forbiddenMarks: string
  /**
   * 从**我们自己那张商品图**上读到的品牌 / logo / 字样（原样返回）。
   *
   * 【2026-10-26 主人问「不能识别我放入的产品上的品牌吗」】
   * 能，就在同一次视觉请求里读。但要注意：商品图上经常是**供应商的水印**，
   * 不是我们自己的品牌（那 5 组里，棕榈树上是「锦和」、包上是 huagingone）。
   * 所以读出来只用来**预填**，界面上必须可见可改。
   */
  ourBrand: string
  /**
   * 我们商品的**外轮廓几何描述**（视觉模型读出来的）。
   *
   * 【2026-10-31 主人第二次反馈】「靠背的形状没完全按图片展示 ——
   * 我放入的产品靠背是蝴蝶结形状，有的出图变成四四方方的。」
   *
   * 原来的 `structureLock` 只让模型「数」部件（茎/叶/盆），
   * 对家具这类商品**完全没约束外轮廓**，模型就按最常见的样子简化成方块。
   * 所以单开一个字段专门描述轮廓，并在每张卡上写死「轮廓一个像素都不许改」。
   */
  silhouette: string
  /**
   * 我们商品的结构清单（茎数 / 叶数 / 盆形色 / 配件）。
   *
   * 【2026-10-27 主人】「一些仿生类的需要做到改之后的商品主体与放入产品图片的主体一致，
   * 不能多一些东西少一些东西」。仿生植物是重灾区：模型会把叶子画多、把盆换成更高档的，
   * 结果买家到手觉得和图上不一样。
   */
  structureLock: string
  /** 背景里「应该被换色」的区域说明（纯色墙 / 渐变 / 大面积填色 / 背景里出现竞品商品本身）。 */
  bgColorZone: string
  /**
   * 背景是不是**实景照片**（窗、家具、植物、墙面材质）。
   *
   * 【2026-10-27 主人选方案 A】实景照片的背景**不换色**，只允许极轻微的整体色温偏移。
   * 原因：拿棕榈树那组真图验证时，米色墙被推成了绿墙——偏离原图太多。
   * 竞品花过钱拍的实景照，保住它比强行同色系更安全。
   */
  /**
   * 商品类别（视觉模型判断）：use / decor / storage。
   *
   * 【2026-10-27 主人】「使用类的在背景方面以参考图的背景为主」——
   * 三类商品的背景要求不一样，所以要带上这个字段做分支。
   * 空字符串表示判断不出来，按最保守的「照参考图」处理。
   */
  productClass: "use" | "decor" | "storage" | ""
  bgIsPhoto: boolean
  /**
   * 背景里有没有**竞品商品本身**（例如厨房墙面就是竞品的瓷砖）。
   *
   * 这一条优先级高于 bgIsPhoto：即使背景是实景照片，
   * 只要画面里大面积是竞品商品，就必须换成我们商品的色系，否则等于给竞品做广告。
   */
  bgHasCompetitorProduct: boolean
  /** 我们商品主色的中文叫法 */
  ourColorName: string
  /** 我们商品主色的 #RRGGBB */
  ourColorHex: string
  /**
   * 我们商品的**材质类别**：fabric / foam / metal / plastic / wood / ceramic / glass / leather / plant / stone / other。
   *
   * 【2026-11-18】加它是因为材质锁原来写死了"布料"：一件 EVA 泡沫地垫也被塞了
   * 「先看这块布的织法」——错误先验。有了类别，代码才能拼对的那一段。
   */
  materialClass: string
  /** 我们商品材质的描述（表面/织法/光泽/绒毛），用于"不许换材质"那一段 */
  materialLock: string
  /**
   * 我们商品的**品类词**（俄语，1~3 个词）。
   *
   * 【2026-11-18】品类名是文字映射里最容易串成对手的一项，以前没有任何落点。
   */
  ourCategory: string
  /**
   * **这张参考图里有没有人物 / 动物**（视觉模型判断）。
   *
   * 【2026-11-28 补短板】对照 LinkFox 爆款复刻提示词第 4 段：
   * 「图二有人物就加入人物，图二没有人物就不加；加入时匹配目标市场人群，全新形象，
   *   同一组图中保持同一人的发型、脸型、肤色一致。」
   *
   * 我们原来只有 `productFidelityZh` 里一句「参考图里有人物就必须照样出现」，
   * 但**没有任何跨图一致性的约束** —— 三张参考图都有人，就会出三个不同的人。
   * 所以先把「有没有人」做成字段，再由成卡时统一下发人物特征。
   */
  hasPerson: boolean
  /**
   * 人物特征描述（发色 / 脸型 / 肤色 / 体型 / 服装风格）。
   *
   * 第一张判断出 `hasPerson=true` 的参考图会填这一项，后续卡片复用同一份，
   * 用来保证「同一组图里是同一个人」。空串表示这次没读到。
   */
  personLock: string
  /**
   * **这张参考图是怎么展示商品的**（视觉模型判断）。
   *
   * 【2026-10-31 主人】
   * 「爆款复刻跟套图本质不是同一个东西，别拿套图的所有要求去限制爆款复刻；
   *   放入商品图片时由模型去解析图片中商品的展示，去判断商品是如何展示的，
   *   例如展示了商品一个细节、商品的材质等等，判断出来之后依照我自己的产品去生成对应的图片。」
   *
   * 所以这里把「展示方式」做成一等字段，代码按它分支给规则，
   * 而不是把所有参考图都当成「整件商品的主图」处理。
   */
  shot: HotShotKind
  /** detail / scale 时：参考图这一帧到底拍的是哪个部位（中文，给界面看）。 */
  shotPart: string
  /** 同一张图里，我们商品上对应的部位（或「我们没有这个结构」的说明）。 */
  ourShotPart: string
  /** 这张图的拍摄角度：正面 / 侧面 / 45° 俯视 / 俯视 / 微距。 */
  shotAngle: string
  /**
   * 商品有没有**被画面裁掉**（只看这一点决定要不要「完整入镜」）。
   *
   * 【2026-10-31 拿到六张真图后发现的坑】
   * 光看 `shot` 不够：尺寸图（ГАБАРИТЫ）里两把椅子**整把都在画面里**，
   * 只是加了尺寸线；而「舒适高度」那张椅子腿被桌子挡住、画面也裁掉了下半截。
   * 两张都是 scale，一个不该裁、一个该裁。
   * 所以「裁不裁」只看这一个布尔，不再靠类别猜。
   */
  productCropped: boolean
  blocks: HotLayoutBlock[]
}

/**
 * 从模型回复里抠出 JSON。
 *
 * 桌面程序用的是贪婪正则 `\{.*\}`，只要回复里出现两段 JSON
 * （比如 Markdown 代码块里带示例），就会把从第一个 `{` 到最后一个 `}`
 * 的整段都抠出来，然后解析失败。
 * 这里改成**括号配平**：从第一个 `{` 开始数，找到真正配对的 `}`。
 * 顺便剥掉 ```json 代码块围栏。
 */
export function extractJsonObject(raw: string): Record<string, unknown> | null {
  if (!raw) return null
  // 先剥 Markdown 代码块围栏，免得围栏里的示例 JSON 被当成答案。
  const withoutFence = raw.replace(/```(?:json)?/gi, '')
  const start = withoutFence.indexOf('{')
  if (start < 0) return null

  let depth = 0
  let inString = false
  let escaped = false

  for (let index = start; index < withoutFence.length; index += 1) {
    const char = withoutFence[index]

    if (escaped) {
      escaped = false
      continue
    }
    if (char === '\\') {
      escaped = true
      continue
    }
    // 字符串里的花括号不算括号，否则 {"a":"{"} 会被误判。
    if (char === '"') {
      inString = !inString
      continue
    }
    if (inString) continue

    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) {
        try {
          const parsed: unknown = JSON.parse(withoutFence.slice(start, index + 1))
          return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : null
        } catch {
          return null
        }
      }
    }
  }

  return null
}

/** 取字符串字段，兼容模型换着写法给键名。 */
function pickString(source: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = source[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
    if (typeof value === 'number') return String(value)
  }
  return ''
}

/**
 * 取数组字段。
 * 模型经常把 `blocks` 写成 `sections` / `layout` / `elements`，都要认。
 */
function pickArray(source: Record<string, unknown>, keys: string[]): unknown[] {
  for (const key of keys) {
    const value = source[key]
    if (Array.isArray(value) && value.length) return value
  }
  return []
}

/**
 * 把模型返回的 JSON 规整成 `HotLayout`。
 *
 * **必须宽容**：视觉模型给键名不稳定（`zone`/`pos`、`text_ru`/`text`），
 * 只要有一处对不上就整张丢弃的话，用户会看到「一张都拆不出来」而不知道为什么。
 * 只有「一个区块都没有」才算失败 —— 那说明它真的没看懂图。
 */
/**
 * 把模型回复里的「是/否」读成真正的布尔。
 *
 * 视觉模型经常把布尔写成字符串（"true" / "да" / "есть" / "1"），
 * 直接 Boolean("false") 会得到 true —— 于是「照片背景不换色」这条就失效了。
 * 所以这里只认明确的肯定词，其余一律当 false（**默认不换色，宁可保守**）。
 */
/**
 * 把模型返回的商品类别归一到三个值。
 *
 * 视觉模型可能写中文、俄文或英文（use / decor / storage / использование / 收纳…），
 * 所以这里按关键词认，认不出来返回空串——**空串按「照参考图」处理，最保守**。
 */
function normalizeProductClass(raw: string): "use" | "decor" | "storage" | "" {
  const text = (raw || "").trim().toLowerCase()
  if (!text) return ""
  if (/storage|хране|органайз|контейнер|мусор|хранени/.test(text)) return "storage"
  if (/storage|收纳|放置|储藏/.test(text)) return "storage"
  if (/use|использ|функц|действ|使用|功能/.test(text)) return "use"
  if (/decor|декор|созерц|观赏|装饰|摆放/.test(text)) return "decor"
  return ""
}

/**
 * 把模型返回的「展示方式」归一到五种。
 *
 * 认不出来就返回空串，下游按 `full`（整件）处理 —— 这是最保守的一档：
 * 宁可画整件商品，也不要误判成局部、把商品裁掉。
 */
export function normalizeShotKind(raw: string): HotShotKind {
  const text = (raw || '').trim().toLowerCase()
  if (!text) return ''
  // 【2026-11-18 补三类版式】放在最前面：这三类容易被 full / detail 的关键词先截走。
  // 注意别抢走既有分类：只认很明确的词（不碰 "规格/размер"，那还是 scale）。
  if (/cutaway|разрез|срез|слои|剖面|分层|结构图|剖面图|原理/.test(text)) return 'cutaway'
  if (/two.?panel|две.?част|上下|两格|上下分栏|上下两格/.test(text)) return 'twopanel'
  if (/feature|benefit|преимуществ|卖点|特点|亮点|列表/.test(text)) return 'features'
  if (/detail|детал|фрагмент|крупн|макро|micro|close.?up|局部|细节|材质/.test(text)) return 'detail'
  if (/scale|размер|габарит|尺寸|规格/.test(text)) return 'scale'
  if (/set|комплект|набор|套装|组合/.test(text)) return 'set'
  if (/use|использ|человек|животн|场景|使用/.test(text)) return 'use'
  if (/full|целиком|целый|полностью|整件|整体|主图/.test(text)) return 'full'
  return ''
}

/**
 * 这张参考图是不是「只拍了一部分商品」。
 *
 * detail（材质/结构/工艺特写）和 scale（尺寸标注）都属于这一类：
 * **参考图本身就没给整件商品**，这时候再要求「商品必须完整入镜」就是自相矛盾，
 * 模型只能缩回去画整件 —— 那正好就是主人报过的「出来的图是统一的」。
 */
export function isPartialShot(layout: HotLayout): boolean {
  // 明确读到「商品被裁掉」就按局部处理（微距、腿被挡住、只给一块）。
  if (layout.productCropped) return true
  // 读不到这个布尔时（旧记录 / 模型漏答），退回按类别判断：
  // detail 一定是局部；scale 不确定，所以**不**算局部（宁可画整件，也别把尺寸图裁坏）。
  return layout.shot === 'detail'
}

function pickBool(source: Record<string, unknown>, keys: string[]): boolean {
  for (const key of keys) {
    const value = source[key]
    if (typeof value === "boolean") return value
    if (typeof value === "number") return value !== 0
    if (typeof value === "string") {
      const text = value.trim().toLowerCase()
      if (["true", "yes", "да", "есть", "1", "y"].includes(text)) return true
      if (["false", "no", "нет", "0", "n", ""].includes(text)) return false
      // 写成一整句话时，看开头是不是否定
      if (text.startsWith("нет") || text.startsWith("no") || text.startsWith("false")) return false
      if (text.startsWith("да") || text.startsWith("yes") || text.startsWith("true")) return true
      return false
    }
  }
  return false
}

export function parseHotLayout(raw: string, index: number): HotLayout | null {
  const parsed = extractJsonObject(raw)
  if (!parsed) return null

  // 先把「这张图怎么展示商品」读出来：它决定「一个文字块都没有」时算不算失败。
  const shot = normalizeShotKind(pickString(parsed, ['shot', 'shot_type', 'shotType', 'display', 'показ']))
  const rawBlocks = pickArray(parsed, ['blocks', 'sections', 'layout', 'elements', 'items'])
  const blocks: HotLayoutBlock[] = []
  for (const item of rawBlocks) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const block = item as Record<string, unknown>
    const textRu = pickString(block, ['text_ru', 'textRu', 'ours_ru', 'new_ru', 'text'])
    const sourceRu = pickString(block, ['source_ru', 'sourceRu', 'source', 'original', 'origin_ru', 'origin'])
    // 两个都没有的区块没有意义（既不知道要写什么，也不知道原来多长）。
    if (!textRu && !sourceRu) continue

    const sizeRaw = block.size_pct ?? block.sizePct ?? block.height_pct ?? block.heightPct
    const sizePct = typeof sizeRaw === 'number' ? sizeRaw : Number.parseFloat(String(sizeRaw ?? ''))
    blocks.push({
      zone: pickString(block, ['zone', 'pos', 'position', 'area', 'place']),
      kind: pickString(block, ['kind', 'type', 'role', 'block']),
      style: pickString(block, ['style', 'typography', 'font']),
      sizePct: Number.isFinite(sizePct) ? Math.max(0, Math.min(100, sizePct)) : 0,
      sourceRu,
      // 模型漏了改写时退回原文：位置和长度至少是对的，比空着强。
      textRu: textRu || sourceRu,
    })
  }

  // 【2026-10-31】纯局部特写（面料微距、结构怼近）本来就可能一个字都没有。
  // 以前这种情况直接判「模型没看懂图」把整张丢掉 —— 那等于把最该复刻的那几张扔了。
  // 所以：只有「没有文字块 而且 连展示方式都判断不出来」才算失败。
  if (!blocks.length && !shot) return null

  const paletteRaw = parsed.palette
  const palette = Array.isArray(paletteRaw)
    ? paletteRaw.map((item) => String(item || '').trim()).filter(Boolean)
    : []

  return {
    index,
    canvas: pickString(parsed, ['canvas', 'ratio', 'aspect', 'size']),
    background: pickString(parsed, ['background', 'bg']),
    palette,
    productSlot: pickString(parsed, ['product_slot', 'productSlot', 'product', 'product_zone']),
    graphics: pickString(parsed, ['graphics', 'decor', 'decorations', 'icons']),
    notes: pickString(parsed, ['notes', 'note', 'remarks']),
    forbiddenMarks: pickString(parsed, [
      'forbidden_marks',
      'forbiddenMarks',
      'must_remove',
      'mustRemove',
      'competitor_marks',
    ]),
    ourBrand: pickString(parsed, ['our_brand', 'ourBrand', 'our_product_brand', 'own_brand']),
    silhouette: pickString(parsed, ['silhouette', 'outline', 'silhouette_lock', 'our_silhouette', 'shape']),
    structureLock: pickString(parsed, [
      'structure_lock',
      'structureLock',
      'our_structure',
      'ourStructure',
      'product_structure',
    ]),
    bgColorZone: pickString(parsed, ['bg_color_zone', 'bgColorZone', 'background_zone', 'backgroundZone']),
    productClass: normalizeProductClass(
      pickString(parsed, ["product_class", "productClass", "class", "category"]),
    ),
    bgIsPhoto: pickBool(parsed, ["bg_is_photo", "bgIsPhoto", "background_is_photo"]),
    bgHasCompetitorProduct: pickBool(parsed, [
      "bg_has_competitor_product",
      "bgHasCompetitorProduct",
      "background_has_competitor_product",
    ]),
    ourColorName: pickString(parsed, ['our_product_color', 'ourProductColor', 'our_color', 'ourColor']),
    ourColorHex: pickString(parsed, [
      'our_product_color_hex',
      'ourProductColorHex',
      'our_color_hex',
      'ourColorHex',
    ]),
    materialClass: pickString(parsed, ['material_class', 'materialClass', 'our_material_class', 'материал_тип']),
    materialLock: pickString(parsed, ['material_lock', 'materialLock', 'our_material', 'material']),
    ourCategory: pickString(parsed, ['our_category', 'ourCategory', 'our_type', 'ourType', 'категория']),
    hasPerson: pickBool(parsed, ['has_person', 'hasPerson', 'with_person', 'people', 'person']),
    personLock: pickString(parsed, ['person_lock', 'personLock', 'person_desc', 'model_desc', '人物']),
    shot,
    shotPart: pickString(parsed, ['shot_part', 'shotPart', 'part', 'detail_part', 'what_is_shown']),
    ourShotPart: pickString(parsed, [
      'our_shot_part',
      'ourShotPart',
      'our_part',
      'our_equivalent',
      'matching_part',
    ]),
    shotAngle: pickString(parsed, ['shot_angle', 'shotAngle', 'angle', 'ракурс']),
    productCropped: pickBool(parsed, ['product_cropped', 'productCropped', 'cropped', 'is_cropped']),
    blocks,
  }
}

/** 区块位置的中文说法（给界面看的中文提示词用）。 */
const ZONE_LABELS: Record<string, string> = {
  top: '顶部',
  upper: '上中',
  middle: '中部',
  lower: '下中',
  bottom: '底部',
}

/** 区块类型的中文说法。 */
const KIND_LABELS: Record<string, string> = {
  headline: '大标题',
  subline: '副标题',
  badge: '角标 / 贴纸',
  'icon-row': '图标行',
  text: '正文',
  label: '小标注',
  cta: '行动按钮',
  product: '商品本体',
  footer: '页脚',
}

function zoneLabel(zone: string): string {
  return ZONE_LABELS[zone.toLowerCase()] || zone || '位置未说明'
}

function kindLabel(kind: string): string {
  return KIND_LABELS[kind.toLowerCase()] || kind || '文字块'
}

/**
 * 把参考图上的数字抹掉，换成占位符。
 *
 * 【2026-10-31】尺寸图（ГАБАРИТЫ / 舒适高度）上印满了**对方椅子的真实数字**。
 * 拆解会把它们原样放进 `text_ru`，而卡片规则又写着「内容就用上面给的俄语」——
 * 两条直接打架，模型只会照抄数字。所以这里先把数字抹掉：
 * 有我们自己的尺寸就由 prompt 里的真实值补上，没有就留空占位。
 */
export function maskReferenceNumbers(text: string): string {
  return (text || '')
    .replace(/(\d+(?:[.,]\d+)?)\s*(см|мм|кг|kg|cm|mm)/gi, '___ $2')
    .replace(/(\d+(?:[.,]\d+)?)/g, '___')
}

/**
 * **只抹"带单位的测量值"**（160 см / 23×18,5×3,3 см / 500 мл / 2 м / 60 кг）。
 *
 * 【2026-11-14 补】上一个函数 `maskReferenceNumbers` 会把**所有数字**抹掉 ——
 * 那对尺寸图是对的，但对主图就是灾难：`гарантия 12 месяцев`（保修 12 个月）会被抹成 `___ месяцев`。
 * 所以非尺寸图用这个"窄版"：只处理明显是**规格**的写法。
 */
export function maskMeasurements(text: string): string {
  return (text || '')
    // 先处理「数字×数字×数字」这种三维尺寸（可能带单位也可能不带）
    .replace(/(\d+(?:[.,]\d+)?)\s*[×x]\s*(\d+(?:[.,]\d+)?)\s*[×x]\s*(\d+(?:[.,]\d+)?)/gi, '___×___×___')
    // 二维「数字×数字」（如 30×30 см）——【2026-11-28 真跑补】
    // 真图实测：`30×30 СМ` 只被抹成 `30×___ СМ`，前面那个 30 漏掉了，
    // 因为上面那条只认三维。补一条二维的，并允许后面跟可选的单位。
    .replace(/(\d+(?:[.,]\d+)?)\s*[×x]\s*(\d+(?:[.,]\d+)?)(?=\s*(?:см|мм|м|cm|mm|m)\b|\s|$)/gi, '___×___')
    // 再处理「数字 + 单位」，单位后面不能再跟字母（避免误伤 12 месяцев 之类的普通词）
    // 【2026-11-18】补数量词：参考图上的「3 шт」「комплект」「набор」以前不会被抹，会被照抄成我们的数量。
    // 【2026-11-28 真跑补】补面积单位 m²/м²/cm²/см²/кв.м —— 真图实测 `2,88 m²` 从来没被抹掉
    //   （单位表里原来只有线性的 м/см，漏了面积的 ² 写法），成品上原样印了竞品的面积。
    .replace(
      /(\d+(?:[.,]\d+)?)\s*(м²|m²|см²|cm²|кв\.?\s*м|см|мм|мл|кг|дюйм|шт|компл(?:ект)?|набор|пар|объ[её]м|м|л|г|cm|mm|ml|kg|m)(?![а-яёa-z])/gi,
      '___ $2',
    )
}

/**
 * 这一块是不是「尺寸 / 规格」类文字。
 *
 * 【2026-11-18 主人要求】「这次成片里不放尺寸，也不要显示尺寸的标」——
 * 参考图底部那种「РАЗМЕР ПОЛНОГО ЭЛЕМЕНТА / ТОЛЩИНА / РАЗМЕР ПРИ СБОРКЕ」规格行、
 * 以及「32 ШТ В НАБОРЕ」数量角标，整块都不要画。
 * 判据两条：① 文本里出现尺寸/数量词；② 抹掉数字后还留着 ___ 占位符（说明原文带数字）。
 */
const SIZE_TEXT_RE =
  /(см|мм|м²|м2|кв\.?\s*м|дюйм|шт|компл|набор|габарит|размер|толщин|высот|ширин|глубин|диаметр|вес|масса|mm|cm|m²)/i
function isSizeBlock(block: HotLayoutBlock): boolean {
  const text = `${block.textRu || ''} ${block.sourceRu || ''}`
  return SIZE_TEXT_RE.test(text) || text.includes('___')
}

/** 把一张拆解结果拼成中文脚本（界面显示 / 用户可改的那一份）。 */
function layoutCardBodyZh(layout: HotLayout, brandName = '', productSize = '', hideSize = false): string {
  // 参考图上的**规格数字**一律先抹掉：那是对方的真实尺寸，照抄就等于给买家错信息。
  // 【2026-11-14 改】以前只抹"尺寸图"；实测主图/使用图上的角标、卖点也带规格
  // （绿植「160 см」、垫枕尺寸、耳机线长都出过这个问题），所以**所有图都抹**，
  // 但非尺寸图用"窄版"（只抹带单位的测量值），别把「保修 12 个月」这种也抹了。
  const needMask = !productSize.trim()
  // 本单要求「不放尺寸」时，规格行/数量角标整块剔除 —— 剩下的块数就是模型要画的数量
  const blocks = hideSize ? layout.blocks.filter((block) => !isSizeBlock(block)) : layout.blocks
  const lines = blocks.map((block, i) => {
    const parts = [`${i + 1}) ${zoneLabel(block.zone)}｜${kindLabel(block.kind)}`]
    if (block.style) parts.push(`样式：${block.style}`)
    if (block.sizePct > 0) parts.push(`约占高度 ${block.sizePct}%`)
    // 尺寸图：给了我们的尺寸就不抹（我们的数字会补进尺寸线）；没给就全抹。
    // 非尺寸图：**一律**抹掉"带单位的测量值"——那类图没有尺寸线来承接我们的数字，
    // 留着对方的数字就是等着被照抄（绿植「160 см」、垫枕尺寸都是这么漏出去的）。
    const text =
      layout.shot === 'scale'
        ? (productSize.trim() ? block.textRu : maskReferenceNumbers(block.textRu))
        : maskMeasurements(block.textRu)
    parts.push(`俄语文字：«${text}»`)
    return parts.join('｜') + '。'
  })

  const meta: string[] = []
  if (layout.canvas) meta.push(`画幅：${layout.canvas}。`)
  if (layout.background) meta.push(`背景：${layout.background}。`)
  if (layout.palette.length) meta.push(`配色：${layout.palette.join(' / ')}。`)
  if (layout.productSlot) meta.push(`商品位置：${layout.productSlot}。`)
  if (layout.graphics) meta.push(`图形元素：${layout.graphics}。`)

  return (
    `第${layout.index}张：照抄第 ${layout.index} 张参考图的版式，只把商品和文字换成我们的。` +
    (hideSize
      ? '**本单明确要求：画面里不出现任何尺寸与规格标注**（尺寸行、尺寸标签、尺寸图标、长短标线、数量角标、м²/см/шт 全部不要）。' +
        '参考图上那些位置**留空**，用背景或商品自然补上：**不要自己编数字、不要写占位符、不要留空格边框**。'
      : '') +
    meta.join('') +
    (lines.length
      ? '版式分区（从上到下，**顺序 / 位置 / 占比 / 字号层级全部照抄，不许改**）：' + lines.join('')
      : '这张参考图上**一个字的文案都没有**，成品也不许加任何文字。') +
    (layout.notes ? `其他要点：${layout.notes}。` : '') +
    (lines.length
      ? '硬规则：参考图上有几个文字块就画几个，不许合并、不许新增、不许漏；' +
        // 【2026-11-18】「局部换产品、不重写整图」这条铁律以前只有散句，现在写成一句通则可核验的：
        // 没点名要改的地方默认不动（豆包规则二的验收口径）。
        '**本张只改两样：商品主体、以及与商品直接相关的那几行文字；其余区域（构图、分栏、背景、人物与动作、装饰、图标、角标、边框）一律保持参考图原样 —— 没点名要改的地方默认不动。**' +
        '所有画面文字必须是俄语并且必须真的写出来，内容就用上面每一条给的俄语，不要自行改写、不要译成中文；' +
        // 【2026-10-31 实测】没有底色/没有框的「自由文字块」被画到画面下半部、压到图边，
        // 一半字在框外。这类块必须明确「整行都在画面内、四周留边、不许压边、不许出框」。
        '**没有底色的文字块也要完整在画面内**：每一行都要整行可见，四周留出安全边距，' +
        '**不许有一半字压到画面边缘、不许有一半探出画面外、不许被裁掉**；' +
        '位置对不上时，**宁可把它整体挪进画面里，也不许让它出框**。' +
        // 【2026-10-31 第二轮实测】改了措辞之后字是回到画面里了，但它被塞进了最右下角、
        // 压在商品身上，四周没有留白。所以还要约束「不许贴着商品、不许贴边角、要有呼吸空间」。
        '**留白要求**：这个块四周至少留出画面宽度的 5% 空白，' +
        '**不许贴着画面四角、不许压在商品主体上、不许和别的文字块贴在一起**；' +
        '位置实在放不下时，**缩小字号也要保住留白**，不要硬挤。' +
        '**画面里出现了什么，文字就只能写什么**：文案里不许提我们商品上没有的部件或材质' +
        '（参考图写「软扶手」而我们没扶手，就改写成我们真有的部位；写「天鹅绒」而我们是别的布料，就换成我们真实的材质名）。' +
        '文字和画面打架的那张是废片。'
      : '硬规则：**画面里不要出现任何文字、logo、水印、角标**；' +
        '连一个字母都不许加，连俄语也不许加。') +
    spatialConsistencyZh() +
    forbiddenBlockZh(layout, brandName) +
    categoryLockZh(layout) +
    (hideSize ? '' : sizeBlockZh(productSize)) +
    (hideSize || layout.shot !== 'scale' ? '' : scaleNumbersZh(productSize)) +
    (layout.shot === 'set' ? setShotZh(productSize) : '') +
    (layout.hasPerson ? personLockZh(layout) : '') +
    (isPartialShot(layout) ? partialShotZh(layout) + partialFidelityZh(layout) : productFidelityZh(layout)) +
    (layout.shot === 'use' ? useShotZh() : '') +
    (isPartialShot(layout) ? partialBgZh() : bgRecolorZh(layout)) +
    productColorLockZh(layout) +
    silhouetteLockZh(layout) +
    materialLockZh(layout)
  )
}

/**
 * 「这张参考图只拍了一部分商品，就按同一个局部来画我们的商品」这一段（中文版）。
 *
 * 【2026-10-31 主人】
 * 「爆款复刻跟套图本质不是同一个东西，但是长久的分类是一致的，别拿套图的所有要求去限制爆款复刻；
 *   在放入商品的图片时由模型去解析图片中商品的展示，去判断商品是如何展示的，
 *   例如展示了商品一个细节、商品的材质等等，判断出来之后依照我自己的产品去生成对应的图片。」
 *
 * 为什么必须单独写一段、而不是沿用「商品必须完整入镜」：
 *   那一句是给**主图**用的（当初是为了治「商品出框被裁」）。
 *   碰上参考图本身就是一个微距或者尺寸图时，它和参考图直接打架 —— 模型只能缩回去画整件，
 *   结果就是「几张图长得一样」。所以局部图要用完全相反的规则。
 */
function partialShotZh(layout: HotLayout): string {
  const part = (layout.shotPart || '').trim()
  const ours = (layout.ourShotPart || '').trim()
  const angle = (layout.shotAngle || '').trim()
  const kindText = layout.shot === 'scale' ? '尺寸 / 规格图' : '局部特写'
  return (
    `**这张是${kindText}：参考图（第 1 张）只给了商品的一部分，成品也只画那一部分。**` +
    (part ? `参考图拍的部位是：${part}。` : '') +
    (ours ? `换成我们商品上对应的部位：${ours}。` : '') +
    (angle ? `机位角度：${angle}，和参考图一致。` : '') +
    '**构图必须照参考图的裁切**：参考图裁到哪里，成品就裁到哪里；' +
    '**明确禁止**为了让商品完整而入镜、禁止拉远、禁止缩小、禁止补出整件商品。' +
    '**看不到整件商品是对的**，这一张本来就不该看到整件。' +
    '**材质 / 颜色 / 纹理 / 做工必须取我们商品图（第 2 张）上的真实样子**，' +
    '不许美化、不许换成更高档的质感、不许把纹理画得更规整。' +

    (ours && /没有|无|缺/.test(ours)
      ? `**参考图那个结构我们的商品上没有**（${ours}）：按上面说的替代部位来画，不要凭空给我们的商品加一个它没有的结构。`
      : '') +
    '参考图里如果有手、人、宠物碰到商品，位置和姿势照参考图；' +
    '但他们接触的那一块必须是我们商品真实的表面。'
  )
}

/** 同上的英文版。 */
function partialShotEn(layout: HotLayout): string {
  const part = (layout.shotPart || '').trim()
  const ours = (layout.ourShotPart || '').trim()
  const angle = (layout.shotAngle || '').trim()
  const kindText = layout.shot === 'scale' ? 'size / dimension card' : 'detail close-up'
  return (
    `**This reference (image 1) is a ${kindText}: it shows only PART of the product, and the output must show only that same part.** ` +
    (part ? `The part photographed in the reference is: ${part}. ` : '') +
    (ours ? `Use the corresponding part of OUR product: ${ours}. ` : '') +
    (angle ? `Camera angle: ${angle} — same as the reference. ` : '') +
    '**Match the reference crop exactly**: crop where the reference crops. ' +
    '**Explicitly forbidden**: pulling back to include the whole product, zooming out, shrinking the part, or adding back the rest of the product. ' +
    '**Not seeing the whole product is correct** — this card is not supposed to show it. ' +
    '**Material, colour, texture and workmanship must come from our product photo (image 2) as they really are**: ' +
    'no beautifying, no upgrading to a nicer finish, no tidying the texture into a regular pattern. ' +

    (ours && /no |not |missing|absent|без /i.test(ours)
      ? `**The reference has a structure our product does not have** (${ours}): draw the substitute part described above — ' +
        'never invent a structure our product lacks. `
      : '') +
    'If a hand, a person or a pet touches the product in the reference, keep its position and pose; ' +
    'but the surface it touches must be our product\'s real surface. '
  )
}

/**
 * 局部特写的背景规则。
 *
 * 【2026-10-31 实测】局部图如果沿用「照参考图的房间画，不换墙不换地板」，
 * 会出现「微距特写里要求重现整间屋子」这种荒唐指令 —— 微距根本没有屋子。
 * 所以局部图只要求：背景照参考图那条（虚化/单色/材质），不许借我们商品图的背景。
 */
function partialBgZh(): string {
  return (
    '**背景照参考图（第 1 张）**：参考图这块背后是什么——虚化的、单色的、还是同一块材质延伸出去——就照它画。' +
    '**不要**为了「场景感」在局部图里补出房间、家具、窗户；**也不要**借我们商品图的背景。' +
    '**文字颜色、图标、胶囊条底色照参考图**，不许跟着我们的商品变色。'
  )
}

/** 同上的英文版。 */
function partialBgEn(): string {
  return (
    '**Background follows the reference (image 1)**: whatever sits behind that patch there — blurred, flat colour, or the same material continuing — reproduce it. ' +
    'Do **not** add a room, furniture or windows to a macro card for the sake of "scene"; and do **not** borrow our product photo\'s background. ' +
    '**Text colours, icons and pill fills stay as in the reference**; never follow our product hue.'
  )
}

/**
 * 局部特写专用的「商品一致性」——**只讲这一块**。
 *
 * 【2026-10-31 实测发现的坑】局部图如果沿用整件那套
 * 「枝条 / 叶片 / 花头逐项对得上 + 数一遍叶片」，
 * 会变成自相矛盾：画面里根本看不到整件，怎么数？
 * 而且那套词是给仿生植物写的，套到椅子上会变成
 * 「不许把普通花盆换成更好看的盆」，纯属错位。
 *
 * 所以局部图只约束**这一块的材质、颜色、纹理、做工**。
 */
function partialFidelityZh(layout: HotLayout): string {
  const ours = (layout.ourShotPart || '').trim()
  const structure = (layout.structureLock || '').trim()
  return (
    '**这一块必须是我们商品真实的表面**：' +
    (ours ? `部位：${ours}。` : '') +
    '颜色、明暗、纹理走向、纤维粗细、走线方式、边缘处理，全部照我们商品图（第 2 张）上那一块的实际样子；' +
    '**不许美化**：不许把布面画得更细更平、不许把线脚画得更整齐、不许加原图没有的光泽或磨砂感。' +
    (structure ? `我们这件商品整体的结构是：${structure}。这一块画出来要和它对得上。` : '') +
    '**自查**：把成品和我们商品图并排放大，看这一块的颜色和纹理是不是同一件东西。'
  )
}

/** 同上的英文版。 */
function partialFidelityEn(layout: HotLayout): string {
  const ours = (layout.ourShotPart || '').trim()
  const structure = (layout.structureLock || '').trim()
  return (
    '**This patch must be the real surface of our product**: ' +
    (ours ? `Part: ${ours}. ` : '') +
    'colour, light and shade, grain direction, fibre thickness, stitching, edge finish — all exactly as that patch looks in our product photo (image 2); ' +
    '**no beautifying**: do not make the fabric look finer or smoother, do not neaten the stitching, do not add gloss or a matte finish the photo does not have. ' +
    (structure ? `The overall structure of our product is: ${structure}. This patch must agree with it. ` : '') +
    '**Self-check**: put the output next to our product photo, zoomed in — the colour and grain must read as the same material.'
  )
}

/**
 * 「商品外轮廓一个像素都不许改」这一段（中文版）—— **所有卡片都加**。
 *
 * 【2026-10-31 主人第二次反馈（原话）】
 * 「产品的一些内容没有完全按照图片去展示，我放入的图片产品的靠背的形状是蝴蝶结形状、有的图片是四四方方的」
 *
 * 实测确认：我们的椅子靠背是**两瓣 + 中间收腰的花瓣/蝴蝶结形**，
 * 但出图里有几张被画成**一整块方方正正的弧形靠背**（就是对手那把椅子的形状）。
 *
 * 为什么会这样：`structure_lock` 只让视觉模型「数部件」（枝条/叶子/盆），
 * 家具这类商品**根本没有描述外轮廓**，模型就按训练里最常见的「圆角方块靠背」去补。
 * 「不许改商品」这句太笼统，管不住「形状被偷懒简化」。
 *
 * 所以这一条**单独写、写死**：先用语言把轮廓描出来，再逐条禁止简化。
 */
/**
 * 商品颜色锁（中文版）—— **所有卡片都加**，位置在 silhouetteLock 之前。
 *
 * 【2026-11-28 真跑后补，原因是实测出了硬伤】
 * quality 从上游缺省档降到 medium 之后，追了一次 6 张批量：
 *   参考图（竞品）是**黑色**地垫，我们自己的商品是**蓝灰白**，
 *   结果封面那张把商品画成了**纯黑** —— 直接照抄了竞品颜色。
 * 这是电商主图的致命错误（买家收到货颜色不符）。
 *
 * 查下来根因是：颜色信息在整套提示词里**只有一个落点**（bgRecolor 的"背景取色区间"），
 * **商品本体自己该是什么颜色，从来没有被单独写死过**。
 * productFidelity 里只有一句"颜色照原图"——那是软约束，
 * 高质量档位下模型会好好读图，medium 档位下它就随手挑了参考图的颜色。
 *
 * 所以补这一条：把拆解时从**我们自己商品图**读出的主色（名称 + HEX）写成硬规则，
 * 并且明确"参考图那个颜色不是我们的，不许沿用"。
 *
 * 为什么必须给 HEX 而不只是"蓝色"：medium 档位对文字的服从度也会降，
 * 一个具体色值比一个颜色词更难被忽略；而且色值能和成品直接比对。
 */
function productColorLockZh(layout: HotLayout): string {
  const palette = buildProductPalette(layout.ourColorName, layout.ourColorHex)
  const name = (layout.ourColorName || '').trim()
  if (!palette && !name) return ''
  const head = palette
    ? `**我们商品的真实颜色是 ${palette.name}，主色值 ${palette.hex}**`
    : `**我们商品的真实颜色是 ${name}**`
  return (
    '**商品本体的颜色必须是我们商品图（第 2 张）上的真实颜色，这一条压过参考图的一切配色**。' +
    head +
    '。' +
    '**参考图里那件商品的颜色不属于我们**（那是竞品的配色）：' +
    '**哪怕是黑 / 白 / 灰这种"看着高级"的颜色，也不许照抄过来**；' +
    '成品里商品的主色必须和上面这个色值对得上，深一点浅一点可以接受，' +
    '**但不能换成另一个颜色**。' +
    (palette
      ? `**自查**：取成品商品的色值，和 ${palette.hex} 比 —— 明显不是同一个颜色，这张就是废片。`
      : '**自查**：把成品和我们商品图并排看，是不是同一种颜色 —— 不是同一件东西的样子，这张就是废片。') +
    '**允许变**：受光面与背光面带来的明暗、高光、环境反光；**不允许变**：色相本身。'
  )
}

/** 同上的英文版（真正发给模型的那一份）。 */
function productColorLockEn(layout: HotLayout): string {
  const palette = buildProductPalette(layout.ourColorName, layout.ourColorHex)
  const name = (layout.ourColorName || '').trim()
  if (!palette && !name) return ''
  const head = palette
    ? `**Our product's real colour is ${palette.name}, dominant value ${palette.hex}**`
    : `**Our product's real colour is ${name}**`
  return (
    '**The colour of the product body must be the real colour from our product photo (image 2) — this overrides every colour choice in the reference**. ' +
    head +
    '. ' +
    '**The colour of the competitor product in the reference does not belong to us**: ' +
    '**never copy it over, not even when it is black, white or grey and "looks premium"**; ' +
    'the product in the output must read as the colour above — slightly darker or lighter is fine, ' +
    '**a different hue is not**. ' +
    (palette
      ? `**Self-check**: sample the product colour in the output and compare it with ${palette.hex} — clearly a different colour makes the card a write-off. `
      : '**Self-check**: put the output next to our product photo — if it does not read as the same colour, the card is a write-off. ') +
    '**Allowed to vary**: brightness on lit and shadowed faces, specular highlights, ambient reflections; **not allowed**: the hue itself.'
  )
}
/**
 * 商品的外轮廓形状不许改（中文版）—— **所有卡片都加**。
 *
 * 【2026-10-31 主人第二次反馈】「产品的靠背形状没完全按图片展示：
 * 我放入的产品靠背是蝴蝶结形状，有的出图变成四四方方的」。
 * 根因：`structure_lock` 只让模型「数」部件（枝条/叶子/盆），
 * 对家具这类商品**完全没约束「外轮廓长什么样」**，模型就按最常见的样子简化成方块/整块。
 * 所以单开一个字段专门描述轮廓，并在每张卡上写死「轮廓一个像素都不许改」。
 *
 * 【2026-11-28 补一段】对照 LinkFox 爆款复刻提示词，发现我们缺「看不见的那一面怎么推」：
 * 只锁轮廓不够，换机位时未展示区域全是自由发挥。补了「只能按已可见线索推、推不出就遮挡」。
 */
function silhouetteLockZh(layout: HotLayout): string {
  const shape = (layout.silhouette || '').trim()
  return (
    '**商品的外轮廓形状必须和商品图（第 2 张）一模一样，一个像素都不许改**。' +
    (shape ? `我们这件商品的轮廓是：${shape}。` : '') +
    '**禁止把轮廓简化成常规形状**：不许把「两瓣 / 多瓣、中间收腰」的靠背画成一整块方方正正的弧形板；' +
    '不许把花瓣形、蝴蝶结形、扇形、波浪形改成圆角矩形；' +
    '不许把左右不对称的形状改成对称；不许把外扩的形状改成竖直；' +
    '不许为了好画而补上一块本没有的整块背板或闭合边框。' +
    '**画之前先对照商品图数一遍轮廓：有几瓣 / 几段、在哪里收腰、顶部是平的还是弧的、左右两侧是直的还是外扩的**，' +
    '画完再对一遍，少一瓣多一瓣都算废片。' +
    '**参考图里看不见的那一部分，只能按我们商品图（第 2 张）上已经看得见的线索往下推**：' +
    '用已可见的颜色分布、材质、厚度、边缘处理和连接关系去推，' +
    '**不许凭「这类东西一般长这样」补一个原图没有的结构**；' +
    '推不出来就让那一面被遮挡、留在画面外，宁可看不见，也不要自己设计一个出来。' +
    '**允许变**：整体缩放、透视角度（参考图要求的那个角度）、光影；**不改变的是什么**：轮廓本身。'
  )
}

/** 同上的英文版。 */
function silhouetteLockEn(layout: HotLayout): string {
  const shape = (layout.silhouette || '').trim()
  return (
    '**The outer silhouette of the product must match the product photo (image 2) exactly — not a single pixel may change**. ' +
    (shape ? `The silhouette of our product is: ${shape}. ` : '') +
    '**Never simplify the silhouette into a conventional shape**: do not turn a two-lobed / multi-lobed backrest with a pinched waist into one solid rounded rectangular panel; ' +
    'never turn a petal, bow, fan or wave shape into a rounded rectangle; ' +
    'never make an asymmetric shape symmetric; never straighten an outward-flaring shape; ' +
    'never add a back panel or a closed frame that the product does not have. ' +
    '**Before drawing, count the silhouette against the photo**: how many lobes or segments, where it pinches in, whether the top line is flat or arched, whether the sides are straight or flare out; then check again after drawing — one lobe missing or extra makes the card a write-off. ' +
    '**Any part of the product that the reference does not show may only be inferred from what our product photo (image 2) actually shows**: ' +
    'infer it from the visible colour distribution, material, thickness, edge treatment and how the parts connect. ' +
    '**Never fill it in from "things like this usually look like that"** — never invent a structure the photo does not show. ' +
    'If it cannot be inferred, keep that side hidden or out of frame; showing less is correct, designing something new is not. ' +
    '**Allowed to change**: overall scale, the viewing angle the reference requires, and lighting; the silhouette itself is not negotiable.'
  )
}

/**
 * 「布料种类不许换」这一段（中文版）—— **所有卡片都加**，不只局部图。
 *
 * 【2026-10-31 真图实测】我们的椅子实物是**细密平滑的科技布**，
 * 六张出图里有几张把布面画成了粗颗粒的颗粒绒（bouclé），
 * 买家收到货会觉得「不是图上那种布」。原来的「不许美化、不许换更高档的质感」
 * 管不住这件事 —— 模型认为颗粒绒更高级。所以必须**点名列举不许换成哪几类**，
 * 并要求它先读我们商品图上这块布的织法。
 */
/**
 * 材质锁：**按商品真实的材质类别**拼，不再默认它是布料。
 *
 * 【2026-11-18 修】原来这里是无条件的「不许换布料种类（这一条对所有图都成立）……先看这块布的织法」，
 * 那是 2026-10-31 为一款科技布椅子写的。实测一件 **EVA 泡沫拼接地垫** 也被塞了这段话 ——
 * 模型每张图都被要求去读"布的织法"，这是**错误先验**，会干扰商品本体。
 * 现在按拆解读出来的 `material_class` 分支：fabric 走原文（对布料依旧最严），
 * 其它材质换成同形状的"不许换材质"，读不出来就说"以商品图为准"，不瞎指认。
 */
function materialLockZh(layout: HotLayout): string {
  const cls = (layout.materialClass || '').trim().toLowerCase()
  const material = (layout.materialLock || '').trim()
  if (cls === 'fabric') {
    return (
      '**不许换布料种类（这一条对所有图都成立）**：' +
      '我们商品图上是细密平滑的布面（平纹 / 细密织），就不许画成颗粒绒 / 羊羔绒 / 毛圈布 / 天鹅绒 / 亚麻 / 皮革；' +
      '反过来也一样 —— 不许把粗织纹换成平滑面。' +
      '也不许加原图没有的起伏、绒毛、粗颗粒、凹凸感。' +
      '**先看我们商品图（第 2 张）上这块布的织法，出图必须用同一种织法、同一种光泽度**。'
    )
  }
  const kind =
    cls === 'foam' ? '这是发泡材料（EVA / 泡沫类）'
      : cls === 'metal' ? '这是金属'
        : cls === 'wood' ? '这是木质'
          : cls === 'ceramic' ? '这是陶瓷'
            : cls === 'glass' ? '这是玻璃'
              : cls === 'plastic' ? '这是塑料'
                : cls === 'leather' ? '这是皮革'
                  : cls === 'plant' ? '这是仿真植物'
                    : '这是我们商品图上的那件商品'
  return (
    '**不许换材质（这一条对所有图都成立）**：' +
    (material ? `我们商品图（第 2 张）的材质是：${material}。` : '') +
    `${kind}：不许画成别的材质（布面、绒毛、皮革、木头、金属都不许换），` +
    '也不许加原图没有的纹理、绒毛、凹凸、颗粒，或把哑光画亮、把亮面画哑。' +
    '**出图的材质与表面必须以我们商品图（第 2 张）为准**。'
  )
}

/** 同上的英文版。 */
function materialLockEn(layout: HotLayout): string {
  const cls = (layout.materialClass || '').trim().toLowerCase()
  const material = (layout.materialLock || '').trim()
  if (cls === 'fabric') {
    return (
      '**Never change the fabric type (this holds for every card)**: ' +
      'if our product photo shows a fine, smooth weave, do not draw bouclé, sherpa, terry, velour, linen or leather; ' +
      'and the reverse holds too — never smooth out a coarse weave. ' +
      'Do not add relief, pile, coarse grain or bumps the photo does not have. ' +
      '**First read the weave of the fabric in our product photo (image 2); the output must use the same weave and the same sheen**.'
    )
  }
  const kind =
    cls === 'foam' ? 'this is a foam product (EVA / foam)'
      : cls === 'metal' ? 'this is metal'
        : cls === 'wood' ? 'this is wood'
          : cls === 'ceramic' ? 'this is ceramic'
            : cls === 'glass' ? 'this is glass'
              : cls === 'plastic' ? 'this is plastic'
                : cls === 'leather' ? 'this is leather'
                  : cls === 'plant' ? 'this is an artificial plant'
                    : 'this is the product shown in our product photo'
  return (
    '**Never change the material (this holds for every card)**: ' +
    (material ? `our product photo (image 2) shows: ${material}. ` : '') +
    `${kind} — do not redraw it as another material (not fabric, not fleece, not leather, not wood, not metal), ` +
    'and do not add texture, pile, bumps or grain the photo does not have, and do not make a matte surface glossy or a glossy one matte. ' +
    '**The material and surface in the output must match our product photo (image 2).**'
  )
}

/**
 * 「整个画面得是一个讲得通的三维空间」这一段（中文版）—— **所有卡片都加**。
 *
 * 【2026-11-28 补短板】对照 LinkFox 爆款复刻提示词第 3 段，发现我们这边缺了一整类约束：
 * 我们的规则几乎全是否定式（不许改这个、不许加那个），能防错，
 * 但**没有一句话告诉模型「这些东西在空间里应该怎么待着」**。
 * 实测表现：人物坐着的时候和椅子接触不上、多件商品堆叠时彼此穿透、
 * 桌面场景里物体各自打自己的光（一张图里两个光源方向）。
 *
 * LinkFox 原文那句是：「画面是一个连贯的三维空间，所有物体共享统一透视与光源，
 * 具备正确的遮挡关系与接触关系，所有材质都保持其真实物理属性，物体之间不互相穿透。」
 *
 * 我们**不整段照抄**，改成可核验的三条：光源只有一个方向、遮挡要有前后关系、
 * 接触要有投影和接触点。这样出问题能指出是哪条没做到。
 */
function spatialConsistencyZh(): string {
  return (
    '**整张图必须是一个讲得通的三维空间**：' +
    '**光源只能有一个方向**，所有物体（商品、人物、道具、背景）的亮面、暗面、投影方向必须一致，' +
    '不许出现「商品被左光照、人物被右光照」这种一张图两个太阳；' +
    '**遮挡关系必须正确**：谁在前面谁在后面，边缘要真的挡住，不许两块东西互相穿透、也不许糊在一起分不清前后；' +
    '**接触必须有接触**：物体放在桌面上就要贴着桌面、落在桌面上的投影要和桌面接上，' +
    '**不许悬空、不许半陷进去、不许影子落在没有东西的地方**；' +
    '**材质保持真实物理属性**：金属反光、玻璃透光、布面吸光、哑光不反光，不许把一种材质的反光特性画到另一种上。' +
    '**前景、中景、远景的透视必须同一套**：不许商品用平视、背景用俯视。'
  )
}

/** 同上的英文版（真正发给模型的那一份）。 */
function spatialConsistencyEn(): string {
  return (
    '**The whole image must read as one coherent three-dimensional space**: ' +
    '**there is only one light direction** — every object (product, person, props, background) must agree on which side is lit, which is in shadow and which way shadows fall; ' +
    'never light the product from the left and the person from the right; ' +
    '**occlusion must be correct**: whatever is in front really covers what is behind, edges actually overlap — objects must never interpenetrate or blur into one another; ' +
    '**contact must be real contact**: something resting on a table touches the table and its shadow meets that surface — ' +
    '**nothing floats, nothing sinks halfway in, no shadow falls where there is no surface**; ' +
    '**materials keep their real physical behaviour**: metal is reflective, glass transmits, fabric absorbs, matte stays matte — never apply one material\'s reflectance to another. ' +
    '**Foreground, midground and background share one perspective**: never a level product against a top-down background.'
  )
}

/**
 * 「人 / 宠物怎么和商品相处，要按**我们的**商品结构来」这一段（中文版）。
 *
 * 【2026-10-31 主人给的例子】参考图里模特**盘腿坐在带扶手的软椅上**，
 * 而我们的商品是**没有扶手的餐椅**。原来的规则只写了「参考图有人就必须有人」，
 * 却没写「人和商品怎么接触」——模型只能二选一：把扶手画上（改了我们的商品），
 * 或者把人删掉（按原规则算废片）。两条都错。
 *
 * 这跟当初猫爬架那次是同一个问题（猫比碗大、骑在碗沿上），
 * 那次只给动物补了规则，人这一侧一直是空的。
 */
function useShotZh(): string {
  return (
    '**人与商品的接触方式必须按我们商品的真实结构来**：' +
    '参考图里的人是靠着扶手 / 窝在靠背 / 伸手够某个部件，' +
    '**我们的商品如果没有那个部件，就不要画出那个部件，让人自然地落在我们商品真实有的面上**' +
    '（坐垫上、靠背上、平台上、地面上），姿势要自然、重心要稳、看起来真的坐得下。' +
    '**明确禁止**：为了迁就参考图里的人而给我们的商品加扶手 / 加边 / 加靠垫；' +
    '也禁止因为「没地方坐」就把人删掉。' +
    '**人的体型和商品的大小关系也要对**：商品是普通餐椅就别把人画成陷进一张大沙发里。'
  )
}

/** 同上的英文版。 */
function useShotEn(): string {
  return (
    '**How the person touches the product must follow OUR product\'s real structure**: ' +
    'if the reference shows someone resting on an armrest, sinking into a wing back, or reaching for a part, ' +
    'and **our product has no such part, do not draw that part** — let the person rest naturally on a surface our product actually has ' +
    '(seat, backrest, platform, floor), in a natural, balanced pose that genuinely fits. ' +
    '**Explicitly forbidden**: adding an armrest, a rim, or a cushion to our product just to accommodate the person in the reference; ' +
    'and equally forbidden: deleting the person because "there is nowhere to sit". ' +
    '**The person-to-product scale must also be right**: if the product is an ordinary dining chair, do not draw the person sunk into a big sofa.'
  )
}

/**
 * 套装 / 组合图（shot = set）的比例锚定（中文版）。
 *
 * 【2026-11-28 补短板】对照 LinkFox 爆款复刻提示词第 3 段那句
 * 「产品及场景物品的尺寸必须符合现实世界的真实比例，不得为填充画面而放大或缩小任何物体，
 *   有尺码的严格遵照尺码比例」——我们这边原来只有两处还在守着：
 *   · `useShot` 管「人和商品的大小关系」；
 *   · `scaleNumbers` 管尺寸图上的数字。
 * **纯套装图两头都不占**：没有人物、没有尺寸线，商品被放大填满画面这件事就完全没人管。
 * 实测表现是多件商品摆在一起时，主品被放大到不成比例，或者配件缩得看不见。
 *
 * 所以 for set 单独补一段：**已知真实尺寸时按尺寸画，未知时用「同类物体的大小常识」当锚点**，
 * 而不是「摆满画面好看」。
 */
function setShotZh(productSize: string): string {
  const size = productSize.trim()
  return (
    '**这张是套装 / 多件组合：件与件之间的相对大小必须符合真实产品**。' +
    (size ? `**主品已知真实尺寸：${size}，画面里的比例必须按这个数来**；` : '') +
    '**不许为了画面好看把主品放大**、**也不许把配件缩到看不见**；' +
    '同一套里各件的大小关系按「真实拿在手上时的大小」摆，不是按「排版填满画面」摆。' +
    '**必须有参照物说明大小**：如果画面里没有人物、也没有尺寸线，就按真实使用场景给一个已知大小的参照物' +
    '（桌面、手、水杯、A4 纸这类），让买家一眼能看出这件东西多大；' +
    '**参照物本身的尺寸也必须真实**，不许画一个巨大的杯子去衬一个小商品。' +
    '**多件之间不许互相穿透、不许叠成一堆看不清那一件是主体**。'
  )
}

/** 同上的英文版（真正发给模型的那一份）。 */
function setShotEn(productSize: string): string {
  const size = productSize.trim()
  return (
    '**This card is a set / multi-item composition: the relative size between the pieces must match the real products**. ' +
    (size ? `**The main product\'s real size is known: ${size} — the scale in the frame must follow that number**; ` : '') +
    '**never enlarge the main product to fill the frame**, and **never shrink the accessories until they disappear**; ' +
    'size relations within the set follow "how big these actually are in your hand", not "what fills the layout nicely". ' +
    '**There must be a scale reference in frame**: if there is no person and no dimension line, include one object of known real size ' +
    '(a table, a hand, a mug, a sheet of A4) so a buyer can immediately tell how big the product is; ' +
    '**the reference object itself must be at its real size too** — never draw a giant mug to make a small product look right. ' +
    '**Pieces must never interpenetrate, and never stack into a pile where it is unclear which one is the main product**.'
  )
}

/**
 * 人物一致性（中文版）—— 只在 `hasPerson = true` 的卡片上加。
 *
 * 【2026-11-28 补短板】对照 LinkFox 爆款复刻提示词第 4 段
 * 「图二有人物就加入人物，图二没有人物就不加；加入时匹配目标市场人群，全新形象，
 *   同一组图中保持同一人的发型、脸型、肤色一致」。
 *
 * 【2026-11-28 真跑后改正 —— 第一版写错了】
 * 第一版写的是「这张图里的人必须和本组其它图里的是同一个人」，硬性要求统一。
 * 拿 16 张真图 dry-run 后发现这是错的：
 *   参考图 1 是健身房里一对男女做平板支撑；
 *   参考图 3 是办公室里一个中年男性站着办公。
 * **它们本来就是不同的人**，强行统一等于把 1:1 复刻做坏。
 *
 * LinkFox 那句「同一组图保持同一个人」的原意是：**当你要新造一个模特时**，
 * 整组用同一个；而不是「把参考图里本来就不同的两个人改成一个人」。
 * 我们这边的人是从参考图里带过来的，所以正确做法是：
 *   · 参考图里是谁就画谁（按本张的 personLock）；
 *   · 只有当**本组其它卡片里是同一个人**时，才要求发型脸型肤色一致。
 */
function personLockZh(layout: HotLayout): string {
  const person = (layout.personLock || '').trim()
  return (
    '**这张图里有真人（或动物），必须画出来，不许因为难画就删掉**。' +
    (person
      ? `**按参考图里这个人的样子画**：${person}。`
      : '**按参考图里这个人的样子画**：发型、脸型、肤色、体型、服装都照参考图。') +
    '**如果本组其它卡片里出现的是同一个人**（同一个模特），发型、脸型、肤色、体型保持一致，不要每张换一个发色；' +
    '**如果参考图本身就是不同的人**（例如这张是情侣、那张是办公室职员），那就各画各的，不要硬凑成同一个人。' +
    '**人物只是配角**：他/她怎么和商品相处、站在哪、做什么动作，全部照参考图，' +
    '**不许为了突出人物把商品挤小、挡住商品主体或抢走视觉重心**。' +
    '**面部要真实**：正常五官、正常肤色，不许画成塑料感、蜡像感或过度磨皮的美颜脸。'
  )
}

/** 同上的英文版（真正发给模型的那一份）。 */
function personLockEn(layout: HotLayout): string {
  const person = (layout.personLock || '').trim()
  return (
    '**This card contains a real person (or an animal) and it must be drawn — never drop it because it is hard to render**. ' +
    (person
      ? `**Draw the person as they appear in the reference**: ${person}. `
      : '**Draw the person as they appear in the reference**: hair, face shape, skin tone, build and clothing all follow the reference. ') +
    '**If the other cards of this set show the SAME individual** (one model), keep hair, face shape, skin tone and build identical — never a different hair colour per card; ' +
    '**if the references genuinely show different people** (this one a couple, another an office worker), draw each as it is — never force them into one person. ' +
    '**The person is a supporting element**: how they interact with the product, where they stand and what they do all follow the reference; ' +
    '**never shrink the product, cover its body or steal the visual focus just to feature the person**. ' +
    '**The face must look real**: normal features, natural skin — no plastic, waxy or over-smoothed beauty-filter face.'
  )
}

/**
 * 尺寸图（shot = scale）的数字纪律。
 *
 * 【2026-10-31 拿到六张真图后发现的硬问题】
 * ГАБАРИТЫ 那张写满了对方的真实数字：54,5 см / 48,5 см / 45,5 см / 73 см / 150 кг / 6,5 кг；
 * 「舒适高度」那张是 75 см 和 70-75 см。拆解会把它们原样抄进 blocks 的 text_ru，
 * **于是成品上印的就是对方那把椅子的尺寸** —— 我们的椅子尺寸不一样，这就是错信息。
 *
 * 所以尺寸图的数字只有两个合法来源：
 *   ① 用户填的「商品实际尺寸」；
 *   ② 我们自己商品图上印的数字。
 * 两个都没有时，**宁可只画尺寸线不写数字**，也不许照抄参考图的数字。
 */
function scaleNumbersZh(productSize: string): string {
  const raw = productSize.trim()
  if (raw) {
    return (
      `**尺寸图上的数字只能用这个真实值**：这件商品的实际尺寸是 ${raw}。` +
      '参考图上原来的数字是**对方的**，必须逐个换成和这个真实值一致的数；' +
      '换算不出来的那几条，直接把那条尺寸线删掉，不许保留对方的数。'
    )
  }
  return (
    '**⚠️ 参考图上的尺寸数字是对方的，一个都不许照抄。**' +
    '这次没有给这件商品的真实尺寸，所以：' +
    '**尺寸线、箭头、标注框照参考图保留，但数字全部留空**（或只写带「см」单位的空白占位），' +
    '**绝对不许把参考图上的任何数字搬到成品上**（厘米、公斤、度数都不行）。' +
    '宁可这一张只有线和框没有数字，也不许写一个错的数字。'
  )
}

/** 同上的英文版。 */
function scaleNumbersEn(productSize: string): string {
  const raw = productSize.trim()
  if (raw) {
    return (
      `**The only numbers allowed on this size card come from this real value**: the actual size of this product is ${raw}. ` +
      'Every number on the reference belongs to the competitor — replace each one with a value consistent with this real size; ' +
      'for any dimension you cannot derive, delete that leader line entirely rather than keeping the competitor number.'
    )
  }
  return (
    '**WARNING: every dimension number on the reference belongs to the competitor and none may be copied.** ' +
    'No real size was supplied for our product this time, so: ' +
    '**keep the dimension lines, arrows and label boxes as in the reference, but leave the numbers blank** ' +
    '(at most an empty "см" placeholder) — ' +
    '**never carry any reference number into the output** (no cm, no kg, no degrees). ' +
    'Better a size card with lines and boxes but no numbers than a card with a wrong number.'
  )
}

/**
 * 「尺寸数字必须用真实尺寸」这一段（中文版）。
 *
 * 【2026-10-27 主人】「观赏、使用、放置这几类产品都检查一下」。
 * 检查出来的洞：爆款复刻**没有尺寸输入**，卡片上的尺寸数字只能靠模型从商品图上读。
 * 棕榈树那组能对上，是因为商品图上恰好印着「高：90cm」；
 * 换成猫爬架（620mm）或垃圾桶（40cm）这种图上没印数字的，模型就会自己编一个。
 * 所以补一个输入框，并把「人体参照」一起写死。
 */
function sizeBlockZh(productSize: string): string {
  const raw = productSize.trim()
  const cm = parseSizeCm(raw)
  const scale = cm ? describeHumanScale(cm) : null
  if (!raw) return ""
  return (
    "**尺寸必须用这个真实值**：" +
    `这件商品的实际尺寸是 ${raw}。` +
    (scale ? scale.zh : "") +
    "参考图上如果写着别的尺寸数字，**必须改掉换成这个**；图上没有尺寸数字就不要自己加一个。" +
    "画面里商品和人物、动物、家具的大小关系也必须按这个尺寸来，宁可让商品占满画面，也不许为了构图好看把它缩小。"
  )
}

/** 同上的英文版。 */
function sizeBlockEn(productSize: string): string {
  const raw = productSize.trim()
  const cm = parseSizeCm(raw)
  const scale = cm ? describeHumanScale(cm) : null
  if (!raw) return ""
  return (
    "**Use this real size**: " +
    `the actual size of this product is ${raw}. ` +
    (scale ? scale.en + " " : "") +
    "If the reference shows a different size number, **replace it with this one**; if it shows none, do not invent one. " +
    "The product-to-person, product-to-animal and product-to-furniture scale must follow this size too — better to fill the frame than to shrink it for composition."
  )
}

/**
 * 「商品主体必须和我们的商品图一致」这一段（中文版）。
 *
 * 【2026-10-27 主人】「一些仿生类的需要做到改之后的商品主体与放入产品图片的主体一致，
 * 不能多一些东西少一些东西」。
 *
 * 为什么单独写一段而不是塞进别的规则里：
 *   仿生植物是重灾区——模型会「美化」，把叶子画多、画饱满、把塑料盆换成陶盆。
 *   结果买家到手一比，觉得和图上不是一个东西（跟之前 120cm 那次是同一类投诉）。
 *   所以要**把能变的和不能变的分开写**，再给一个可执行的数数自查。
 */
function productFidelityZh(layout: HotLayout): string {
  const structure = (layout.structureLock || '').trim()
  return (
    '**商品主体必须和我们提供的商品图（第 2 张）一致：不许加东西、不许少东西、不许美化**。' +
    (structure ? `我们这件商品的结构是：${structure}。` : '') +
    '画出来的商品必须和商品图里那件**逐项对得上**：枝条 / 叶片 / 花头 / 部件的' +
    '**数量、形状、朝向、疏密、比例、颜色、材质**全部照原图；' +
    '花盆 / 底座 / 配件的形状、颜色、材质也照原图。' +
    '**明确禁止**：多加叶片或花头、少画枝条、把商品画得更饱满更茂盛、' +
    '把普通花盆换成更好看的盆、给商品加原图没有的装饰（丝带、吊牌、蝴蝶结、托盘、小摆件）。' +
    // 【2026-11-18】原来「接触阴影」写在**允许变化**里 —— 商品一换，接触投影就该跟着重算（豆包规则三也点了这条）；
    // 沿用对方的投影形状对不上，一眼假。
    '**允许变化**：光线方向、背景、整体缩放，以及为了配合版式做的轻微角度调整（不超过 15 度）。' +
    '**接触阴影必须随我们的商品重算**：投影方向照参考图的光向，但形状和落点必须贴着我们商品的实际轮廓，' +
    '**不许沿用参考图里对方商品留下的那块投影**。' +
    // 2026-10-27 补：这条只约束「商品本体」。
    // 使用类（猫爬架）参考图上常有猫/人，放置类（收纳）常画成装满东西的样子。
    // 如果只说「不许加东西」，模型会把猫、人、内容物一起删掉——那是错的。
    // 2026-10-27 主人：「第一张的图的背景与生成的背景完全不一致」。
    // 根因：模型把第 2 张（我们的商品图）的背景也借过来了——
    // 商品图左边有扇窗带枝影，出图就多了一扇参考图上根本没有的窗。
    // 所以必须明说：商品图只取本体，它的背景一律丢弃。
    "**第 2 张（我们的商品图）只取商品本体，它的背景一律丢弃**——" +
    "就当这件商品已经被抠出来、放在透明底上。商品图里的桌子、窗、墙面、地面、光影、道具，" +
    "**一样都不许带进成品**。成品里的墙面、地面、窗户、窗帘、家具、光影，**只能来自第 1 张参考图**。" +
    // 【2026-11-18 主人实测】产品4 的商品图本身就是一间儿童房（地垫铺在里面），而参考图6 是「健身房 + 两个人做平板支撑」；
    // 出图把整个儿童房搬了过去，人物和动作全没了。地垫这类**覆盖物**的商品本体跟背景几乎分不开，
    // 所以对"覆盖物类商品"要单独写死：只取颜色花纹材质，铺在参考图的地面上，房间/人物/动作一律照参考图。
    "**如果我们的商品本身就是铺在地面 / 台面 / 墙上的覆盖物**（地垫、地毯、地胶、墙贴、桌布这类）：" +
    "只取它的**颜色、花纹、材质、拼接方式**，按参考图的样子铺在**参考图的地面**上。" +
    "**绝不许把商品图里的那个房间搬过来** —— 商品图里的房间、家具、玩具、人物、动作、光线，一样都不许进成品；" +
    "**成品里是谁、在做什么、什么背景，全部照参考图**：参考图是健身房、两个人在做平板支撑，就照样画这两个人和这个健身房。" +
    "**逐项对照**：参考图背景里有窗户就画窗户，**参考图没有窗户就一处都不许有**；" +
    "参考图有窗帘就画窗帘、没有就不画；地面是什么材质、什么颜色，就照参考图。" +
    "**这一条只约束商品本体**：参考图里本来就有的人物、动物（例如趴在猫爬架上的猫）、" +
    '手、道具和背景陈设，**必须按参考图原样保留**，不要因为我们的商品图里没有就把它们删掉或换掉；' +
    // 2026-10-27 实测：补了「商品图背景一律丢弃」之后，猫反而被整只删掉了。
// 所以必须把「动物/人必须出现」单独写死，而不是只说「保留」。
'收纳类如果参考图画了「里面装着东西」，也照参考图保留，不要清空。' +
'**参考图里如果有动物或人，成品里必须照样出现，一只/一个都不能少**；' +
'少画了动物或人，这一张同样算废片。商品图里没有他们，不是删掉的理由。' +
// 2026-10-27 主人：「要布偶猫蜷着」——动物用我们商品图里那只，不是参考图那只。
'**动物以我们商品图（第 2 张）里的那只为准**：品种、毛色、姿态都照商品图' +
'（例如商品图里是一只布偶猫蜷着睡在碗里，成品就画布偶猫蜷着睡在碗里）。' +
'参考图里的动物只说明「这里应该有一只动物」，**不要照抄它那只的品种和毛色**。' +
'只有我们商品图里根本没有动物时，才用参考图里那只。' +
// 2026-10-27 实测：猫回来了，但缅因猫比碗大，身体两侧溢出碗沿，像「坐在碗上面」。
// 所以还要约束：动物的大小和姿势必须和商品的**结构**匹配。
'**动物的大小和姿势必须和我们的商品结构匹配**：' +
'如果商品有碗 / 窝 / 吊床这类内凹结构，动物要**完整地躺进去、身体不超出内壁边缘**，看起来真的装得下；' +
'装不下就让它坐在平台或地面上，**不要硬塞，也不要让它骑在碗沿上**。' +
'姿势要自然（趴着、躺着、蜷着），不要正对镜头端坐。' +
    '**自查**：把成品和商品图并排放大，从左到右数一遍叶片或部件，数量必须一致。' +
    '这一张是**实物复刻**，不是设计稿：宁可画得不那么完美，也不许和实物不一样。'
  )
}

/** 同上的英文版。 */
function productFidelityEn(layout: HotLayout): string {
  const structure = (layout.structureLock || '').trim()
  return (
    '**The product body must match the product photo we supplied (image 2): add nothing, drop nothing, beautify nothing**. ' +
    (structure ? `The structure of our product is: ${structure}. ` : '') +
    'The drawn product must line up with the photographed one **item by item**: every stem, leaf, flower head and part must keep its ' +
    '**count, shape, orientation, density, proportion, colour and material** exactly as in the photo; ' +
    'the pot / base / accessories keep their shape, colour and material exactly as in the photo. ' +
    '**Explicitly forbidden**: adding leaves or flower heads, dropping stems, drawing the product fuller or lusher than it is, ' +
    'upgrading a plain pot into a nicer one, or adding decorations that are absent from the photo (ribbons, hang tags, bows, trays, small props). ' +
    '**Allowed to change**: light direction, background, overall scale, and a minor angle adjustment of up to 15 degrees to suit the layout. ' +
    '**The contact shadow must be recomputed for OUR product**: keep the light direction of the reference, but the shadow shape and where it lands must follow our product\'s actual outline — ' +
    '**never reuse the patch of shadow the competitor product left behind**. ' +
    "**Image 2 (our product photo) is only a source for the product body — discard its background entirely**: " +
    "treat the product as if it had already been cut out on a transparent background. The table, window, wall, floor, lighting and props from the product photo " +
    "**must not appear in the output at all**. Every wall, floor, window, curtain, furniture piece and shadow in the output **must come from reference image 1 only**. " +
    "**If our product is itself a covering that lies on a floor / surface / wall** (floor mat, rug, floor tile, wall sticker, tablecloth): " +
    "take only its **colour, pattern, material and how the pieces join**, and lay it on **the reference's floor** exactly as the reference lays it. " +
    "**Never bring the room from our product photo over**: the room, furniture, toys, people, actions and lighting in the product photo must not appear at all. " +
    "**Who is in the frame, what they are doing and what the background is must follow the reference**: if the reference shows a gym with two people doing planks, draw exactly that. " +
    "**Check item by item**: if the reference background has a window, draw that window; **if it has none, there must be no window at all**; " +
    "if it has a curtain, draw the curtain, otherwise do not; match the floor material and colour to the reference. " +
    '**This rule constrains the product body only**: people, animals (for example the cat lounging on a cat tree), hands, props and set dressing that already exist in the reference must be **kept exactly as in the reference** — do not delete or replace them just because they are absent from our product photo. ' +
    'If the reference shows a storage item filled with contents, keep it filled as shown; do not empty it. ' +
'**If the reference contains an animal or a person, that animal or person MUST appear in the output — none may be missing**; ' +
'dropping an animal or a person makes the card a write-off as well. Their absence from our product photo is never a reason to delete them. ' +
'**Use the animal from our product photo (image 2)**: match its breed, coat colour and pose ' +
'(for example, if our photo shows a ragdoll cat curled up asleep in the bowl, draw a ragdoll cat curled up asleep in the bowl). ' +
'The animal in the reference only tells you that an animal belongs here — **do not copy that one\'s breed or coat colour**. ' +
'Only fall back to the reference animal when our product photo has no animal at all. ' +
'**The animal\'s size and pose must match the structure of our product**: ' +
'if the product has a bowl, nest or hammock-like recess, the animal must **lie fully inside it, its body not spilling over the inner rim**, so that it genuinely fits; ' +
'if it does not fit, let it sit on the platform or the floor — **never force it in, and never let it perch on the rim**. ' +
'The pose must look natural (lying down, curled up), not sitting upright facing the camera. ' +
    '**Self-check**: put the output next to the product photo, zoom in and count the leaves or parts from left to right — the counts must match. ' +
    'This image is a **faithful reproduction of a real product**, not a design concept: better to look less polished than to differ from the real thing.'
  )
}

/**
 * 「只把背景换成我们商品的色系」这一段（中文版）。
 *
 * 【2026-10-26 主人】「先解决商品配色与背景配色，爆款复刻不需要图片里的一些信息
 * 与商品的颜色一致或相仿」。
 *
 * 拆成两句是因为真图暴露了两个问题：
 *   ① 瓷砖那组：我们的是棕色瓷砖，背景墙却还是竞品的酒红色 → **背景必须跟我们的商品**
 *   ② 但文字颜色、图标、胶囊条是版式的一部分，跟着变就不是复刻了 → **其它一律不动**
 */
function bgRecolorZh(layout: HotLayout): string {
  const zone = (layout.bgColorZone || "").trim()
  const palette = buildProductPalette(layout.ourColorName, layout.ourColorHex)
  const colorLine = palette
    ? `我们商品的主色是 ${palette.name}（${palette.hex}），背景就从 ${palette.tint}（浅）到 ${palette.accent}（深）这个区间里取。`
    : layout.ourColorName
      ? `我们商品的主色是 ${layout.ourColorName}。`
      : ""

  // 【2026-10-27 主人选方案 A】实景照片背景**不换色**。
  // 拿棕榈树真图验证时，米色墙被推成绿墙——偏离原图太多。
  // 唯一例外：背景里大面积的其实就是竞品商品本身（厨房墙面是竞品瓷砖），那必须换。
  // 【2026-10-27 主人】「使用类的在背景方面以参考图的背景为主」。
  // 使用类（猫爬架、工具、家具）的参考图背景就是「使用现场」，
  // 换掉它等于把「这东西用在哪」这个信息丢了，所以这一类**一律照参考图，不换色**。
  if (layout.productClass === "use") {
    return (
      "**背景以参考图为主（使用类）：照参考图的背景画，不要换房间**。" +
      "参考图的背景就是这个商品的「使用现场」，必须**原样重现**：" +
      "同一面墙和墙色、同一个窗户位置、同一块地面材质、同样的家具与陈设、同样的光照方向。" +
      "**明确禁止**：换成另一个房间、换一面墙、换地板材质、增加或减少家具与陈设、把背景改成纯色或渐变。" +
      "也**不要**因为要和我们商品的色系搭配而改动背景颜色。" +
      "**更不许拿我们商品图的背景来凑**：商品图只给商品本体，参考图没有的窗户、窗帘、家具一律不要加。" +
      "**下面这些保持参考图原样**：文字颜色、图标颜色与描边、胶囊条和角标的底色、边框与分隔线。"
    )
  }

  const shouldRecolor = !layout.bgIsPhoto || layout.bgHasCompetitorProduct

  if (!shouldRecolor) {
    return (
      "**背景不换色（实景照片原样保留）**：" +
      "参考图的背景是一张实拍场景照（窗、家具、植物、墙面材质等），" +
      "**必须原样保留这张照片**：构图、物体、光位、材质、颜色都不许改，也不许重画。" +
      "只允许做**极轻微**的整体色温偏移（让画面不至于和我们商品打架），" +
      "**不许把背景墙或任何大面积区域改成别的颜色**。" +
      "**下面这些同样保持参考图原样**：文字颜色、图标颜色与描边、胶囊条和角标的底色、边框与分隔线。"
    )
  }

  return (
    "**背景换色（只换背景，别的一律不动）**：" +
    (zone ? `参考图里需要换色的背景区域是：${zone}。` : "") +
    colorLine +
    "这些背景区域的颜色要换成**我们商品主色的同色系**，不要保留竞品商品的颜色。" +
    (layout.bgHasCompetitorProduct
      ? "**注意：背景里出现的就是竞品商品本身（例如墙面就是竞品的瓷砖或板材），必须整块换成我们商品的色系。**" +
        // 【2026-11-18 主人实测】参考图6（两人在蓝+深灰地垫上做平板支撑）：产品2-米色的成品跟同行原图**逐格一样**，
        // 地垫颜色一格没换。主人原话：「他覆盖的区域换成我的产品主体覆盖的区域」。
        // 所以除了换色，还要把**覆盖范围**写成硬规则。
        "**覆盖范围必须一一对应（硬规则）**：参考图里对方商品盖住了哪块地面 / 台面 / 墙面，我们的商品就要盖住**同一块区域** —— " +
        "范围、形状、边界全部照参考图，他盖到哪我们盖到哪；**那块区域里一格都不许剩下对方的颜色或花纹**，" +
        "也不许缩小、不许只铺一块、不许留空、不许让原本被盖住的材质露出来。" +
        "**动笔前先把那块区域数一遍（几行几列 / 几块），再逐格填成我们的商品。**"
      : "") +
    "**但下面这些必须保持参考图原样、绝对不要跟着变色**：文字颜色、图标颜色与描边、" +
    "胶囊条和角标的底色、边框与分隔线、按钮底色。"
  )
}

/** 同上的英文版。 */
function bgRecolorEn(layout: HotLayout): string {
  const zone = (layout.bgColorZone || "").trim()
  const palette = buildProductPalette(layout.ourColorName, layout.ourColorHex)
  const colorLine = palette
    ? `Our product's dominant colour is ${palette.name} (${palette.hex}); pick the background within the range from ${palette.tint} (pale) to ${palette.accent} (deep). `
    : layout.ourColorName
      ? `Our product's dominant colour is ${layout.ourColorName}. `
      : ""

  // For "use" products the reference background IS the usage scene — never replace it.
  if (layout.productClass === "use") {
    return (
      "**Background follows the reference (functional product)**: reproduce the reference background — do not swap the room. " +
      "That background is where this product is actually used, so reproduce it **exactly**: " +
      "the same wall and wall colour, the same window position, the same floor material, the same furniture and set dressing, the same light direction. " +
      "**Explicitly forbidden**: substituting another room, another wall, another floor material, adding or removing furniture and props, or turning the background into a flat colour or gradient. " +
      "Do **not** change the background colour to match our product hue either. " +
      "**And never borrow the background from our product photo**: it only supplies the product body; any window, curtain or furniture that is absent from the reference must not be added. " +
      "**These stay exactly as in the reference**: text colours, icon colours and strokes, pill and badge fills, borders and dividers."
    )
  }

  const shouldRecolor = !layout.bgIsPhoto || layout.bgHasCompetitorProduct

  if (!shouldRecolor) {
    return (
      "**Do NOT recolour the background (keep the photo as it is)**: " +
      "the reference background is a real scene photograph (window, furniture, plants, wall material). " +
      "**Keep that photograph untouched** — same composition, same objects, same light direction, same materials, same colours; do not repaint it. " +
      "A **very subtle** overall colour-temperature shift is allowed so the scene does not clash with our product, " +
      "but **never turn the background wall or any large area into another colour**. " +
      "**These stay exactly as in the reference too**: text colours, icon colours and strokes, pill and badge fills, borders and dividers."
    )
  }

  return (
    "**Background recolour (background only — nothing else changes)**: " +
    (zone ? `The background areas that need recolouring are: ${zone}. ` : "") +
    colorLine +
    "Recolour those background areas into **our product's hue family**; never keep the competitor product's colour. " +
    (layout.bgHasCompetitorProduct
      ? "**Note: the background itself shows the competitor product (for example a wall clad in their tiles or boards) — that whole area must be recoloured into our product's family.** " +
        "**Coverage must match exactly (hard rule)**: wherever the competitor's product covered a floor / surface / wall, OUR product must cover **the very same area** — " +
        "same extent, same shape, same boundaries, as far as theirs reaches ours reaches; **not a single tile or patch of their colour or pattern may remain inside that area**, " +
        "and it must not be shrunk, left as one small patch, left empty, or reveal the material it was covering. " +
        "**Before drawing, count that area (how many rows / columns / pieces) and then fill every one of them with our product.** "
      : "") +
    "**Everything listed here must stay exactly as in the reference and must NOT be recoloured**: text colours, icon colours and strokes, " +
    "pill and badge fill colours, borders and dividers, button fills."
  )
}

/**
 * 「必须消除对方商品的特有信息」这一段（中文版）。
 *
 * 【2026-10-26 主人】「消除产品的特有信息是必须的」。
 * 只写一句「别抄品牌」不顶用——模型会留半透明水印（豆包那 5 组里
 * Royal Trees / STARLEK / UPCLOUD 全都留下了）。所以这里：
 *   1. 把视觉模型拆出来的**具体那几处**列出来（forbiddenMarks）
 *   2. 补一份兜底清单（品牌/店名/logo/水印/二维码/型号/商品上的印字…）
 *   3. 给了我们的品牌名，就要求在原位置换成我们的；没给就留白
 *   4. 留一句「出现就算废片」，把这条的优先级抬到最高
 */
function forbiddenBlockZh(layout: HotLayout, brandName: string): string {
  const marks = (layout.forbiddenMarks || '').trim()
  const brand = brandName.trim()
  return (
    '**必须消除对方商品的特有信息（这一条压过其它所有要求）**：' +
    (marks ? `参考图上能认出对方商品或店铺的具体是：${marks}。` : '') +
    '这些**一处都不许出现在成品里**，另外还包括：品牌名、店铺名、logo、水印、二维码、型号、' +
    '商品本体上印的字 / 烫印 / 雕刻 / 吊牌 / 专属花纹、包装上的品牌。' +
    (brand
      ? `原来品牌或店名所在的位置，换成我们的品牌 «${brand}»，位置和字号照原位。`
      : '原来品牌或店名的位置直接留白或用同色块替代，不要填任何别的字。') +
    '如果那处本来是在展示卖点（比如商品上的 logo 特写），就用我们的商品在同一位置重新表现，不要照抄对方的图案。' +
    '**我们商品图自带的供应商 logo / 水印 / 条码 / 吊牌同样不许画进成品**（那也是别人的标识）：' +
    '就当它已经被抠掉；如果那个位置原本是展示卖点，就用我们商品的真实表面重新表现。' +
    '**成品里只要出现对方任何品牌或标识，这一张就是废片。**'
  )
}

/** 同上的英文版（真正发给模型的那一份）。 */
function forbiddenBlockEn(layout: HotLayout, brandName: string): string {
  const marks = (layout.forbiddenMarks || '').trim()
  const brand = brandName.trim()
  return (
    '**You must remove every identifying trace of the competitor product (this overrides all other rules)**: ' +
    (marks ? `The specific giveaway marks on the reference are: ${marks}. ` : '') +
    'none of them may appear in the output. That also covers: brand name, shop name, logo, watermark, QR code, SKU code, ' +
    'any print / emboss / engraving / hang tag / signature pattern on the product itself, and any branding on the packaging. ' +
    (brand
      ? `Wherever the competitor brand or shop name stood, put our brand «${brand}» instead, in the same place at the same size. `
      : 'Where the competitor brand or shop name stood, leave it blank or cover it with a matching colour block — never fill it with other words. ') +
    'If that spot was itself a selling point (for example a close-up of a logo on the product), re-show it with OUR product at the same position instead of copying their graphic. ' +
    '**Any supplier logo / watermark / barcode / hang tag present on our own product photo must not be drawn either** (that is someone else\'s mark too): ' +
    'treat it as already removed; if that spot was showing a selling point, re-show it with our product\'s real surface. ' +
    '**If any competitor brand or mark appears in the result, the image is a write-off.**'
  )
}

/**
 * 品类词锁：品牌/品类词只能来自我们商品图，不许沿用参考图的。
 *
 * 【2026-11-18】品类名是文字映射里最容易"串品"的一项（以前全库没有落点）：
 * 参考图写「набор для ванной」，我们的商品其实是地垫 —— 照抄就把买家带沟里了。
 * 数量/容量同理：3 шт / комплект / набор 只认我们商品图，看不出来就不写。
 */
function categoryLockZh(layout: HotLayout): string {
  const category = (layout.ourCategory || '').trim()
  return (
    '**品类词只能用我们商品图（第 2 张）读出来的那个**：' +
    (category ? `就是 «${category}»。` : '拆解没读出来时，只用画面里真实看得见的词，不许套用参考图的品类词。') +
    '参考图上的品类词（对方的商品名）**一个字都不许沿用**；数量 / 容量 / 片数 / 套装件数同样只认我们商品图，' +
    '看不出来就不写，宁可少一句也不要写错。'
  )
}

/** 同上的英文版。 */
function categoryLockEn(layout: HotLayout): string {
  const category = (layout.ourCategory || '').trim()
  return (
    '**The category wording must come from OUR product photo (image 2) only**: ' +
    (category ? `that is «${category}». ` : 'if it was not detected, use only words for what is actually visible; never reuse the reference category. ') +
    'Never reuse any category word from the reference (the competitor product name). ' +
    'Quantity / volume / piece count / set contents likewise come from our product photo only — if it cannot be seen, write nothing rather than something wrong.'
  )
}

/** 拼成英文脚本（真正发给模型的那一份）。 */
function layoutCardBodyEn(layout: HotLayout, brandName = '', productSize = '', hideSize = false): string {
  // 同中文卡：所有图都抹规格；只有尺寸图才用"全抹数字"的狠版
  const needMask = !productSize.trim()
  // 本单要求「不放尺寸」时，规格行/数量角标整块剔除（与中文卡同一口径）
  const blocks = hideSize ? layout.blocks.filter((block) => !isSizeBlock(block)) : layout.blocks
  const lines = blocks.map((block, i) => {
    const parts = [`${i + 1}) zone ${block.zone || 'unspecified'}, kind ${block.kind || 'text'}`]
    if (block.style) parts.push(`style: ${block.style}`)
    if (block.sizePct > 0) parts.push(`about ${block.sizePct}% of the height`)
    const text =
      layout.shot === 'scale'
        ? (productSize.trim() ? block.textRu : maskReferenceNumbers(block.textRu))
        : maskMeasurements(block.textRu)
    parts.push(`Russian text: "${text}"`)
    return parts.join(' | ') + '. '
  })

  const meta: string[] = []
  if (layout.canvas) meta.push(`Canvas: ${layout.canvas}. `)
  if (layout.background) meta.push(`Background: ${layout.background}. `)
  if (layout.palette.length) meta.push(`Palette: ${layout.palette.join(' / ')}. `)
  if (layout.productSlot) meta.push(`Product placement: ${layout.productSlot}. `)
  if (layout.graphics) meta.push(`Graphic elements: ${layout.graphics}. `)

  return (
    `Card ${layout.index}: clone the layout of reference image ${layout.index}, replacing only the product and the wording with ours. ` +
    (hideSize
      ? '**This order explicitly requires: no dimensions and no size/spec labels anywhere on the image** ' +
        '(no dimension rows, no size labels, no size icons, no measuring lines, no quantity badges, no м²/см/шт). ' +
        'Leave those spots empty and let the background or the product fill them naturally: **do not invent numbers, do not draw placeholders, do not leave empty boxes**. '
      : '') +
    meta.join('') +
    (lines.length
      ? 'Layout blocks from top to bottom (**keep the order, position, proportion and type hierarchy exactly as the reference; do not change them**): ' + lines.join('')
      : 'This reference has **no copy at all** — the output must not add any text either. ') +
    (layout.notes ? `Other notes: ${layout.notes}. ` : '') +
    (lines.length
      ? 'Hard rules: as many text blocks as the reference has — do not merge, do not add, do not skip any; ' +
        '**This card changes exactly two things: the product body and the wording that directly concerns it. Everything else (composition, columns, background, people and their actions, decor, icons, badges, borders) stays exactly as in the reference — anything not named here is left untouched by default.** ' +
        'every on-image text must be Russian and must actually be rendered, using exactly the Russian given above; do not rewrite it and never translate it into Chinese; ' +
        '**Even text blocks with no background plate must sit fully inside the frame**: every line fully visible, with a safe margin on all sides; ' +
        '**never let half a line touch the edge, run off the canvas, or get cropped**; ' +
        'if the position does not fit, **move the whole block inward rather than letting it overflow**. ' +
        '**Whitespace requirement**: keep at least 5% of the canvas width of empty space around this block; ' +
        '**never tuck it into a corner, never lay it over the product, never let it touch another text block**; ' +
        'if it does not fit, **shrink the type size rather than cramming it in**. ' +
        '**The copy may only describe what is actually visible**: never mention a part or material our product does not have ' +
        '(if the reference says "soft armrests" and ours has none, write about a part we do have; if it says "velour" and our fabric differs, use our real material). ' +
        'A card where the copy contradicts the picture is a write-off. '
      : 'Hard rules: **no text, no logo, no watermark, no badge anywhere in the image** — not a single letter, not even Russian. ') +
    spatialConsistencyEn() +
    forbiddenBlockEn(layout, brandName) +
    categoryLockEn(layout) +
    (hideSize ? '' : sizeBlockEn(productSize)) +
    (hideSize || layout.shot !== 'scale' ? '' : scaleNumbersEn(productSize)) +
    (layout.shot === 'set' ? setShotEn(productSize) : '') +
    (layout.hasPerson ? personLockEn(layout) : '') +
    (isPartialShot(layout) ? partialShotEn(layout) + partialFidelityEn(layout) : productFidelityEn(layout)) +
    (layout.shot === 'use' ? useShotEn() : '') +
    (isPartialShot(layout) ? partialBgEn() : bgRecolorEn(layout)) +
    productColorLockEn(layout) +
    silhouetteLockEn(layout) +
    materialLockEn(layout)
  )
}

function shotSuffix(layout: HotLayout): string {
  const label = SHOT_LABELS[layout.shot] || ''
  if (!label) return ''
  const part = (layout.shotPart || '').trim()
  return ` · ${label}${part ? `（${part}）` : ''}`
}

/**
 * 一个版式 → 一张脚本卡片。
 *
 * `index` 直接决定「第几张出图」，所以顺序必须和参考图的顺序一致 ——
 * 主人的要求是「生图的数量必须以放入的参考图的数量一样」。
 */
export function buildHotLayoutCards(
  layouts: HotLayout[],
  brandName = '',
  productSize = '',
  options: {
    /** 【2026-11-18】本单要求不出现尺寸与规格标注（默认 false，行为不变） */
    hideSize?: boolean
  } = {},
): OzonScriptCard[] {
  const brand = brandName.trim()
  const size = productSize.trim()
  // 【2026-11-28 真跑后删掉一段错误逻辑】
  //
  // 第一版这里写的是：找出本组第一张有人的卡，把它的人物描述当成全组统一标准，
  // 强行盖到每张有人的卡上（以为这样能实现「同一组图同一个人」）。
  // 拿 16 张真图 dry-run 后发现两个问题：
  //   ① **根本不生效**：流水线是一张 layout 单独调一次本函数（见 hotcopy.ts 的 worker），
  //      这里的 `layouts` 永远只有一个元素，「全组」无从谈起；
  //   ② **语义本来就是错的**：参考图 1 是一对做平板支撑的男女，参考图 3 是办公室中年男，
  //      本来就是不同的人，强行统一会把 1:1 复刻做坏。
  //
  // 现在改成：每张卡用**它自己这张参考图**读到的 personLock（`personLockZh/En` 内部处理），
  // 「是否要求跨图一致」交给提示词里的条件句判断（同一个人就一致，不同人就各画各的）。
  return layouts.map((layout, position) => ({
    index: position + 1,
    key: `hot_${String(position + 1).padStart(2, '0')}_ref${layout.index}`,
    title: `第 ${position + 1} 张 · 复刻参考图 ${layout.index}${shotSuffix(layout)}`,
    // 【2026-10-31】构图安全区只给「整件商品」的卡片加。
    // 参考图本身是微距 / 尺寸图时（isPartialShot），参考图和「完整入镜」是矛盾的，
    // 再加上去模型就只能缩回去画整件 —— 那正是主人报的「出来的图是统一的」。
    prompt: `${isPartialShot(layout) ? '' : FRAMING_SAFE_AREA}${layoutCardBodyZh(layout, brand, size, options.hideSize === true)}`,
    promptEn: `${isPartialShot(layout) ? '' : FRAMING_SAFE_AREA_EN}${layoutCardBodyEn(layout, brand, size, options.hideSize === true)}`,
  }))
}

/* ================================================================== *
 * 结果复核（可选，**默认关闭**）
 *
 * 【2026-11-18 主人要求】出图之后就交，模型把商品画错、文字糊掉、留下同行水印都没人知道。
 * 但复核本身要再调一次视觉模型（多花钱、多等几秒），所以：
 *   - **默认关**：HOT_REVIEW.enabled = false。不开的时候下面这些函数在第一个 if 就返回，
 *     **不读图片、不发请求**，行为和加这段代码之前完全一样；
 *   - 只有调用方明确要求「严格按参考图」时才开（CLI 加 --review / MCP 传 review_result=true）。
 *
 * ⚠️ 这一段是技能包**独有**的增强：frontend/src/api/aiImageHot.ts 那份副本里没有。
 *    本文件抬头写着「整文件重新复制，然后补扩展名」——将来再同步时，
 *    要么把这段带上，要么确认网页版确实不需要它，别默默丢了。
 * ================================================================== */

/** 四项检查的键。顺序 = 提示词里的顺序 = 结果里 items 的顺序。 */
// 【2026-11-18 按豆包规则五补第 5 项】原来只有四项，颜色偏差完全没人看。
export type HotReviewKey = 'product' | 'layout' | 'text' | 'brand' | 'color'

/**
 * 复核开关。
 *
 * 为什么用「可变对象」而不是导出一个常量 false：
 * ESM 的 import 是**只读绑定**，导出常量的话 CLI / MCP 接线时没法把它打开；
 * 导出可变对象，接线处只要写 HOT_REVIEW.enabled = true 这一行就行，不用读懂函数签名。
 * 也支持按次传（reviewHotImageWithRetry 的 enabled 字段），两种取其一。
 */
export const HOT_REVIEW: { enabled: boolean; maxRetry: number } = {
  /** 默认 false：**不开启时一条额外请求都不许发**。 */
  enabled: false,
  /**
   * 不通过时最多重做几次。**上限就是 1**（传更大也只按 1 算）：
   * 要的是「只重做这一张」，每多试一次就多花一次生图的钱，还会拖住整批。
   *
   * 【2026-11-18 默认值 1 → 0】按主人「先交付、不自主返工」的规矩：**默认只报告、不重做** ——
   * 复核照跑、结论照出，交付的永远是原来那张图；要不要重做由人定。
   * 想让它自己重做，显式开 `--review-fix`（CLI）或 `review_fix: true`（MCP）。
   */
  maxRetry: 0,
}

/** 复核请求超时：和拆解同一档（45 秒）。复核只回一小段 JSON，正常 3~10 秒就够。 */
export const HOT_REVIEW_TIMEOUT_MS = HOT_VISION_TIMEOUT_MS

/** 复核温度：0 —— 要的是判定，不是发挥。 */
export const HOT_REVIEW_TEMPERATURE = 0

/** 四项检查的中文名（界面 / 日志直接显示，不要在这里写英文）。 */
export const HOT_REVIEW_CHECKS: Array<{ key: HotReviewKey; label: string }> = [
  { key: 'product', label: '商品一致' },
  { key: 'layout', label: '版式照抄' },
  { key: 'text', label: '文字正确' },
  { key: 'brand', label: '无同行痕迹' },
  { key: 'color', label: '颜色正确' },
]

/**
 * 复核提示词。
 *
 * 用俄语写检查项、用中文要 note，和本文件其它提示词是同一套路子：
 * 这个视觉模型对俄语指令的服从度最高，而 note 是给主人看的，写中文最省事。
 *
 * 三条硬要求，缺一条这次复核就白做：
 *   ① 只回 JSON（不然得靠运气从散文里抠）；
 *   ② 每项都是 ok + note 两个字段（可判定，不要「总体感觉不错」这种散文）；
 *   ③ 拿不准判 false（宁可让人重看一次，也不要把错的图交出去）。
 */
export const HOT_REVIEW_PROMPT =
  'Ты приёмщик карточек товара для Ozon. На входе ДВА или ТРИ изображения строго в таком порядке:\n' +
  '1 — карточка конкурента: это ЭТАЛОН вёрстки, товар на ней чужой;\n' +
  '2 — НАШ товар (если изображений три);\n' +
  'последнее — ТОЛЬКО ЧТО СГЕНЕРИРОВАННАЯ наша карточка: проверяем именно её.\n' +
  'Если изображений всего два, значит НАШ товар не передан: 1 — эталон, 2 — готовая карточка.\n' +
  'Проверь РОВНО пять пунктов и верни СТРОГО JSON, без пояснений и без Markdown-обёрток:\n' +
  '{"product":{"ok":true,"note":"..."},"layout":{"ok":true,"note":"..."},' +
  '"text":{"ok":true,"note":"..."},"brand":{"ok":true,"note":"..."},' +
  '"color":{"ok":true,"note":"..."}}\n' +
  'product — товар на готовой карточке: это НАШ товар? Совпадают ли контур, число частей ' +
  '(ветки / ножки / секции), цвет и материал? Не подменён ли он другим товаром и не упрощён ли до «обычной» формы? ' +
  'Если изображение 2 (наш товар) не передано — проверь хотя бы, что товар не превратился в другой и его форма не упрощена.\n' +
  'layout — вёрстка: каждый блок эталона (заголовок, подзаголовок, плашки, иконки, строки текста, сам товар) ' +
  'стоит на своём месте и занимает примерно ту же долю кадра? Нет пропавших, слипшихся или вылезших за край блоков?\n' +
  'text — текст: весь по-русски, китайских иероглифов нет, слова целые и читаемые, ' +
  'не обрезаны краем кадра и не наложены друг на друга?\n' +
  'brand — нет ли на готовой карточке чужих опознавательных знаков: бренда или названия магазина конкурента, ' +
  'его логотипа, артикула, штрихкода, водяного знака (в том числе на самом товаре)?\n' +
  // 【2026-11-18】颜色项：拿成品和我们商品图（或参考图里对方商品之外的描述）比，别只凭感觉。
  'color — цвет САМОГО ТОВАРА на готовой карточке: совпадает с цветом нашего товара (изображение 2)? ' +
  'Не слишком тёмный и не слишком светлый, не ушёл в другой оттенок (например бежевый не стал белым, голубой не стал синим)? ' +
  'Если изображение 2 не передано — оцени хотя бы, что цвет не «поплыл» и не выглядит грязным или пересвеченным.\n' +
  'Правила ответа:\n' +
  '- ok — только true или false.\n' +
  '- note — по-китайски, не больше 20 иероглифов, только то, что реально видно на картинке (не видно — 看不清).\n' +
  '- Кроме этого JSON — ни одного слова.\n' +
  '- Сомневаешься — ставь false: пропустить брак дороже, чем переделать одну картинку.'

/** 复核单项的结果：ok 可判定，note 是给操作员看的一句话。 */
export interface HotReviewItem {
  key: HotReviewKey
  /** 中文名（来自 HOT_REVIEW_CHECKS），界面直接显示 */
  label: string
  ok: boolean
  /** 中文短句；模型没写就是空串 */
  note: string
}

/**
 * 一张图的复核结论。**结构化、可判定** —— 不要散文。
 */
export interface HotReviewVerdict {
  /** 通过 = 四项都过；任何一项 false 就是不通过。 */
  pass: boolean
  /** 不通过的原因（中文短句，形如「商品一致：轮廓被简化」）；通过时为空数组。 */
  reasons: string[]
  /** 四项明细；模型漏答的项不会出现在这里（见 parsed）。 */
  items: HotReviewItem[]
  /**
   * 模型有没有给出**可判定**的结果。
   *
   * false 时 pass 一律为 true —— 这是**故意的**：复核只是额外的保险，
   * 模型答非所问（返回散文、JSON 残缺、只答了一两项且都说没问题）时，
   * 不能反过来把已经出好的图判死。调用方看到 parsed=false 要把 warning 报给操作员人工看一眼。
   */
  parsed: boolean
  /** 模型原始回复（截断到 400 字），出问题时给人看 */
  raw: string
}

/**
 * 把模型给的「是/否」读成布尔。
 *
 * 为什么要兼容这么多写法：同一个字段实测出现过 true / "true" / "да" / "ok" / 1 五种，
 * 只认 boolean 的话会白白浪费一次复核（模型明明答了，我们读不出来）。
 */
function readReviewOk(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase()
    if (['true', '1', 'yes', 'ok', 'pass', 'passed', 'да', '是', '通过'].includes(text)) return true
    if (['false', '0', 'no', 'fail', 'failed', 'нет', '否', '不通过'].includes(text)) return false
  }
  return null
}

/**
 * 把复核模型的回复解析成可判定的结论。
 *
 * 判定规则（刻意保守，因为「误判合格」和「误判不合格」的代价不一样）：
 *   - 有**任何一项明确不合格** → 不通过（不需要等四项都答齐）；
 *   - 四项都答齐且都合格 → 通过；
 *   - 模型只给了一个总的 pass（没给分项）→ 认这个总判定；
 *   - 其余情况（答了一部分且都说没问题、或者完全没答上来）→ parsed=false + pass=true（放过）。
 *
 * 键名兼容：模型有时写成 product_ok / productNote / {"product": "ok"}，
 * 读不出来就等于这次复核白做，所以尽量认。
 */
export function parseHotReviewVerdict(raw: string): HotReviewVerdict {
  const source = extractJsonObject(raw)
  const items: HotReviewItem[] = []
  let topLevel: boolean | null = null

  if (source) {
    topLevel = readReviewOk(source.pass ?? source.ok ?? source.verdict ?? source.result)
    for (const check of HOT_REVIEW_CHECKS) {
      const node = source[check.key] ?? source[check.key + '_check'] ?? source[check.key + '_match']
      let ok: boolean | null = null
      let note = ''
      if (node && typeof node === 'object' && !Array.isArray(node)) {
        const record = node as Record<string, unknown>
        ok = readReviewOk(record.ok ?? record.pass ?? record.result ?? record.valid)
        note = pickString(record, ['note', 'reason', 'comment', 'why', 'detail', '说明'])
      } else if (node !== undefined) {
        ok = readReviewOk(node)
      }
      if (ok === null) ok = readReviewOk(source[check.key + '_ok'])
      if (!note) note = pickString(source, [check.key + '_note', check.key + '_reason'])
      if (ok !== null) items.push({ key: check.key, label: check.label, ok, note })
    }
  }

  const failed = items.filter((item) => !item.ok)
  let parsed = true
  let pass = true
  if (failed.length) {
    pass = false
  } else if (items.length === HOT_REVIEW_CHECKS.length || topLevel === true) {
    pass = true
  } else if (topLevel === false) {
    pass = false
  } else {
    // 证据不足：放过，但标记 parsed=false 让调用方去提醒人。
    parsed = false
  }

  const reasons = failed.map((item) => item.label + '：' + (item.note || '模型没写原因'))
  if (!pass && !reasons.length) {
    // 模型只给了总判定时，把它的 reasons 数组**逐条**留下（不要拼成一大句，前端要能逐条显示）。
    const list = source && Array.isArray(source.reasons) ? source.reasons : []
    for (const item of list.map((one) => String(one ?? '').trim()).filter(Boolean).slice(0, 4)) {
      reasons.push(item)
    }
    if (!reasons.length) {
      const extra = pickString(source || {}, ['reason', 'note', 'summary', 'why'])
      reasons.push(extra || '模型判了不通过，但没写原因')
    }
  }

  return { pass, reasons, items, parsed, raw: (raw || '').slice(0, 400) }
}

export interface HotReviewRequest {
  /**
   * 这张卡对应的同行参考图。**必需** —— 没有参考图就没有「版式是否照抄」这条可比。
   */
  reference: ImageInput
  /**
   * 我们自己的商品图（可选）。给了复核模型，第 1 项「商品是否一致」才判得准；
   * 不给的话模型只能看成品图本身，判断力差一截。
   */
  product?: ImageInput
  /**
   * 要复核的成品图。三种给法都收：
   *   · http(s) 直链（出图流程给的就是这个）—— 会**先自己下载**再发（见 toReviewImage）；
   *   · data: base64；
   *   · `{ file }` / `{ bytes }` 本地文件或字节（补跑复核已存下来的成品图时用这个）。
   */
  generated: string | ImageInput
  /** 复核用模型，不传沿用 cfg.visionModel */
  model?: string
  timeoutMs?: number
  /** 图片相对路径的解析基准 */
  baseDir?: string
  onFallback?: (message: string) => void
}

/**
 * 回看一张成品图：**一次**视觉请求，返回结构化判定。
 *
 * 图片顺序和提示词里写死的顺序一致：参考图 → 我们的商品图 → 成品图。
 * 成品图这里不做「把 data: 解码成字节、再编码回 base64」的来回转换 ——
 * 视觉接口本来就收 data: 形式的 image_url（gateway 送本地文件时就是这么送的）。
 */
/**
 * 复核要用的成品图：**http 直链就我们自己下载下来，按字节发**。
 *
 * 【2026-11-18 实测】同一张成品图（我们的白色地垫）：
 *   · 按 http 直链发 → 上游自己去下载，模型答 **"Black."（错）**，耗时 **44.9 秒**；
 *   · 我们先下载、按字节发（顺带压到 400KB）→ 模型答 **"White."（对）**，耗时 **9.9 秒**。
 * 这解释了机审为什么大面积报「未提供图片 / 看不清」：上游根本没把图拉全。
 * 下载失败就退回直链，不让复核因此挂掉。
 */
async function toReviewImage(generated: string | ImageInput): Promise<ImageInput> {
  if (typeof generated !== 'string') return generated
  if (!/^https?:\/\//i.test(generated)) return { url: generated }
  try {
    const response = await fetch(generated)
    if (!response.ok) return { url: generated }
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (!bytes.length) return { url: generated }
    return { bytes, file: 'generated.png' }
  } catch {
    return { url: generated }
  }
}

export async function reviewHotImage(cfg: GatewayConfig, request: HotReviewRequest): Promise<HotReviewVerdict> {
  const images: ImageInput[] = [request.reference]
  if (request.product) images.push(request.product)
  images.push(await toReviewImage(request.generated))
  const raw = await chat(cfg, {
    prompt: HOT_REVIEW_PROMPT,
    images,
    // 【2026-11-18 主人要求】复核：三张一组、**不压缩、不拼接、就是原图**
    rawImages: true,
    model: request.model || cfg.visionModel,
    temperature: HOT_REVIEW_TEMPERATURE,
    timeoutMs: request.timeoutMs ?? HOT_REVIEW_TIMEOUT_MS,
    baseDir: request.baseDir,
    onFallback: request.onFallback,
  })
  return parseHotReviewVerdict(raw)
}

/**
 * 把复核结论翻成「重做时追加到提示词末尾」的一段英文。
 *
 * 为什么要把中文意见套一层英文说明：这段是给**生图模型**看的，
 * 而它手上的提示词整份是英文 / 俄文。复核模型写的 note 是中文（给主人看的），
 * 所以这里明说「下面这些是中文意见，按意思改，别把汉字画上去」——
 * 和 composeImagePrompt 里那句「Chinese instruction → render Russian」是同一个套路。
 */
export function buildHotReviewFixNote(verdict: HotReviewVerdict): string {
  const lines = verdict.items
    .filter((item) => !item.ok)
    .map((item) => '- ' + item.key + ': ' + (item.note || 'mismatch'))
  const body = lines.length
    ? lines.join('\n')
    : '- ' + (verdict.reasons.join('; ') || 'the reviewer rejected this image')
  return (
    '[Redo — fix only these defects] A reviewer rejected the previous attempt:\n' +
    body +
    '\nThe reviewer notes above are in Chinese: translate their meaning, fix exactly those defects, ' +
    'and keep everything else (layout, product, colours, wording, framing) unchanged. ' +
    'Never render the Chinese characters themselves.'
  )
}

export interface HotReviewRunRequest {
  /** 开关。不传就取全局 HOT_REVIEW.enabled（默认 false）。 */
  enabled?: boolean
  /** 这张卡对应的参考图；没有就跳过复核（只提醒，不改结果） */
  reference?: ImageInput
  /** 我们的商品图（建议给；理由见 HotReviewRequest.product） */
  product?: ImageInput
  /** 刚出的图（data: 或 http(s)）。没开复核时原样返回，不读不写。 */
  generated: string[]
  /** 重做时送的生图参考：必须和第一次出图传给 generateImages 的**完全一致** */
  sourceImages: ImageInput[]
  /** 重做时用的提示词（第一次真正发给生图模型的那份，已 compose 过） */
  prompt: string
  /** 生图模型 / 尺寸 / 张数 / 基准目录：和第一次出图保持同一套 */
  model?: string
  size?: string
  n?: number
  baseDir?: string
  /** 复核用模型，不传沿用 cfg.visionModel */
  reviewModel?: string
  reviewTimeoutMs?: number
  /** 覆盖全局 HOT_REVIEW.maxRetry；函数内部仍钳到 0/1 */
  maxRetry?: number
  onEvent?: (message: string) => void
}

export interface HotReviewRunResult {
  /** 最终采用的图：没开复核 / 复核通过 = 原图；不通过且重做成功 = 重做的那一张 */
  images: string[]
  /** 复核结论；没开复核（或复核压根没跑成）时为 null */
  review: HotReviewVerdict | null
  /** 是不是因为复核不通过而重做了这一张 */
  retried: boolean
  /** 复核 / 重做过程中的提醒，只报给操作员，不影响最终交付 */
  warnings: string[]
}

/**
 * 出图之后的挂钩点：**复核 → 不通过就只重做这一张（最多一次）**。
 *
 * 调用方式（hotcopy.ts 里生成完一张图之后）：
 *   const reviewed = await reviewHotImageWithRetry(cfg, { enabled, reference, product, generated, sourceImages, prompt, ... })
 *   target.images = reviewed.images
 *
 * 三条不变量：
 *   ① **默认关闭时零请求**：第一个 if 就返回，连图片数组都不碰；
 *   ② **只重做这一张**：重做走的是本函数的局部变量，不碰其它卡（其它卡在各自的 worker 里）；
 *   ③ **最多一次**：maxRetry 被钳到 1，且重做完**不再回看**（再看一次就是第三次请求，成本不可控）。
 */
export async function reviewHotImageWithRetry(
  cfg: GatewayConfig,
  request: HotReviewRunRequest,
): Promise<HotReviewRunResult> {
  const enabled = request.enabled ?? HOT_REVIEW.enabled
  // ★★ 这一句就是「默认关闭 = 一条额外请求都不发」的全部实现：
  // 必须放在所有 await / 图片处理之前，否则守不住这个承诺。
  if (!enabled || !request.generated.length) {
    return { images: request.generated, review: null, retried: false, warnings: [] }
  }

  const log = request.onEvent || ((): void => {})
  const warnings: string[] = []

  if (!request.reference) {
    // 没有参考图就没法比「版式照抄」，硬跑等于让模型瞎猜。
    warnings.push('复核跳过：这张卡没有对应的参考图，无从比对版式。')
    return { images: request.generated, review: null, retried: false, warnings }
  }

  let verdict: HotReviewVerdict
  try {
    log('复核中…（' + HOT_REVIEW_CHECKS.map((item) => item.label).join(' / ') + '）')
    verdict = await reviewHotImage(cfg, {
      reference: request.reference,
      product: request.product,
      generated: request.generated[0],
      model: request.reviewModel,
      timeoutMs: request.reviewTimeoutMs,
      baseDir: request.baseDir,
      onFallback: log,
    })
  } catch (error) {
    // 复核自己挂了（超时 / 503）**不能**毁掉已经出好的图：原样交付 + 一条提醒。
    const reason = error instanceof Error ? error.message : String(error)
    warnings.push(
      '复核没跑成（不影响出图，原图照发）：' + reason,
    )
    log('复核没跑成：' + reason)
    return { images: request.generated, review: null, retried: false, warnings }
  }

  if (!verdict.parsed) {
    warnings.push(
      '复核结果读不出来（模型没按 JSON 回），已按「放过」处理：' + verdict.raw.slice(0, 80),
    )
    return { images: request.generated, review: verdict, retried: false, warnings }
  }

  if (verdict.pass) {
    log('复核通过（' + HOT_REVIEW_CHECKS.length + ' 项：' +
      HOT_REVIEW_CHECKS.map((item) => item.label).join(' / ') + '）')
    return { images: request.generated, review: verdict, retried: false, warnings }
  }

  log('复核不通过：' + verdict.reasons.join('；'))

  const maxRetry = Math.min(1, Math.max(0, request.maxRetry ?? HOT_REVIEW.maxRetry))
  if (maxRetry < 1) {
    warnings.push('复核不通过，但配置为重做 0 次：' + verdict.reasons.join('；'))
    return { images: request.generated, review: verdict, retried: false, warnings }
  }

  // ---- 只重做这一张：图片、提示词、模型、尺寸都和第一次出图完全一样，
  //      只多一段「按复核意见改」的说明，避免重做时又跑偏。 ----
  try {
    log('只重做这一张（最多一次）…')
    const redone = await generateImages(cfg, {
      prompt: request.prompt + '\n\n' + buildHotReviewFixNote(verdict),
      images: request.sourceImages,
      model: request.model,
      size: request.size,
      n: request.n,
      baseDir: request.baseDir,
      onProgress: (message) => log('重做：' + message),
    })
    if (!redone.images.length) {
      warnings.push('重做返回了空结果，保留原图。')
      return { images: request.generated, review: verdict, retried: false, warnings }
    }
    // 重做完**不再回看**：所以 review.pass 描述的仍是重做前那张的判定，
    // 调用方看到 retried=true 就知道交付的是重做后的图。
    return { images: redone.images, review: verdict, retried: true, warnings }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    warnings.push('重做失败（保留原图）：' + reason)
    return { images: request.generated, review: verdict, retried: false, warnings }
  }
}
