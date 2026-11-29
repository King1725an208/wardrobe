import { STANDARD_COLORS, STYLE_TAGS, SUBTYPES, type Category, type Season, type Settings } from './types'
import { normalizeCutout } from './image'

export interface AiGuess {
  category?: Category
  subtype?: string
  colors?: string[]
  styles?: string[]
  season?: Season
  brand?: string
  material?: string
}

const VALID_CATEGORIES: Category[] = [
  'top',
  'bottom',
  'dress',
  'outerwear',
  'shoes',
  'bag',
  'accessory',
]
const VALID_SEASONS: Season[] = ['夏', '春秋', '冬']

/** 默认识别模型：lite 价格是 pro 的 1/9，识图够用；解析失败/返回非法时自动降级重试 pro */
const DEFAULT_MODEL = 'doubao-seed-2.1-lite'
const FALLBACK_MODEL = 'doubao-seed-2.1-pro'

/** 识别提示词：标准色表 + 风格定义 + 忽略背景 + 连衣裙/下装辨析 + few-shot 示例 */
const IDENTIFY_PROMPT = `你是电子衣柜的服装录入助手。照片里是一件待录入的衣物（可能挂在衣架或门后），请忽略背景（门、衣架、地板、人等），只描述衣物本身。只输出一个 JSON 对象，不要输出任何其他文字、解释或 markdown。

JSON 字段：
- category: 只能取 top/bottom/dress/outerwear/shoes/bag/accessory。辨析：裤子（牛仔裤/运动裤/休闲裤/短裤）和半身裙都有腰头和腿部结构，选 bottom，绝不要因为颜色或版型像上衣就选 top；连衣裙有肩带、袖子等上半身结构选 dress；开衫、马甲等外搭选 outerwear；冲锋衣内胆、抓绒衣、摇粒绒内胆单独拍时选 top（作为叠穿的一层）；拿不准时先找裤腿或裙摆，裤子不是上衣
- subtype: 这件衣服的子类，按 category 填 key。上衣 top：短袖无袖薄款=Polo/T 恤选 tee_polo，衬衫/格纹/条纹衬衫=shirt，长袖薄 T 恤/打底=long_tee，卫衣/连帽衫=hoodie，毛衣/针织衫/开衫=knit（有厚度的针织），抓绒衣/摇粒绒/冲锋衣内胆/薄羽绒内胆=fleece，其他长袖=other_long。下装 bottom：短裤=shorts，牛仔裤/西裤/薄运动裤=long_thin，束脚/加绒/厚运动裤=long_thick，半身裙=skirt。外套 outerwear：薄夹克/防晒/牛仔外套/薄风衣=thin，冲锋衣/软壳/防风防雨夹克=shell，加绒/棉服/厚外套/羽绒=thick。连衣裙 dress：短袖或无袖=short，长袖=long，针织/毛衣裙=knit。鞋 shoes：运动鞋=sport，板鞋/单鞋/高跟=casual，靴子=boots，凉鞋拖鞋=sandal。包 bag：通勤包/手提包=commute，双肩包/帆布包=casual，旅行/度假包=travel。配饰 accessory：帽子=hat，围巾披肩=scarf，腰带=belt，眼镜=glasses，其他=other。拿不准选最接近的一个，必填。
- colors: 衣物本身的颜色，按面积占比从大到小，最多3个；只能从标准色表中选：黑、白、米白、米黄、灰、卡其、驼色、咖啡、藏青、浅蓝、牛仔蓝、粉、玫红、红、酒红、橙、黄、浅绿、墨绿、紫、花色。多色印花/拼接时主色在前，"花色"放最后。
- styles: 从以下6个标签中选最符合的1-2个：通勤（简洁利落适合上班）、休闲（日常随意）、运动（运动品牌/功能面料/为运动设计）、甜美（浅柔色系、女性化细节）、正式（正装礼服）、度假（鲜艳印花、宽松沙滩感）
- season: 夏/春秋/冬，按面料厚薄和袖长判断：短袖薄款=夏；长袖、针织、卫衣、薄外套=春秋；厚毛衣、羽绒、加绒=冬
- brand: 看清 logo 才填，否则空字符串
- material: 看得出材质才填（棉/羊毛/针织/牛仔/雪纺/尼龙/皮革等），否则空字符串

输出示例：{"category":"outerwear","subtype":"thin","colors":["黑"],"styles":["运动"],"season":"春秋","brand":"Under Armour","material":"尼龙"}`

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(r.result as string)
    r.onerror = reject
    r.readAsDataURL(blob)
  })
}

/**
 * 识别专用小图：长边压到 1024、JPEG 0.85。
 * 实测（tools/bench）：豆包视觉把任意输入归一化成固定 token，分辨率不影响延迟和准确率；
 * 但手机直传 5~12MB 原图 base64 上传要好几秒，压完省掉这段；1024px + detail:'low' 还能把
 * 图像 token 从 ~1700 降到 ~905（省一半费用）。失败就用原图，不阻塞识别。
 */
async function downscaleForAi(blob: Blob): Promise<Blob> {
  try {
    const src = await createImageBitmap(blob)
    const scale = Math.min(1, 1024 / Math.max(src.width, src.height))
    if (scale >= 1) {
      src.close()
      return blob
    }
    const w = Math.max(1, Math.round(src.width * scale))
    const h = Math.max(1, Math.round(src.height * scale))
    const bmp = await createImageBitmap(src, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' })
    src.close()
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    canvas.getContext('2d')!.drawImage(bmp, 0, 0)
    bmp.close()
    const jpeg = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.85))
    return jpeg ?? blob
  } catch {
    return blob
  }
}

/** 浏览器直连方舟会被 CORS 拦截，所以经中转转发（中转不保存 key）。
 *  默认内置火山引擎 API 网关自建的透传中转——国内手机/电脑可直连，开箱即用。 */
export const DEFAULT_AI_PROXY =
  'https://s541k7nhsr3s4fusd2e8k.apigateway-cn-beijing.volceapi.com/api/plan/v3'

function proxyBase(s: Settings): string {
  const base = (s.aiProxyUrl || DEFAULT_AI_PROXY).trim().replace(/\/$/, '')
  if (!base) throw new Error('请先在「设置」页填写 AI 中转地址')
  return base
}

/**
 * 拼方舟接口地址。两种中转形态：
 * - 火山 API 网关（路径已含 /api/plan/v3，直透方舟）→ 直接拼路径
 * - 旧版自建中转（FastAPI / Cloudflare Worker，约定 /ark 前缀转发）→ 拼 /ark + 路径
 */
function arkUrl(base: string, path: '/chat/completions' | '/images/generations'): string {
  return base.endsWith('/v3') ? `${base}${path}` : `${base}/ark${path}`
}

/** 调豆包视觉模型识别衣服属性；无 key 返回 null，失败抛出带中文说明的 Error */
export async function identifyClothing(photo: Blob, s: Settings): Promise<AiGuess | null> {
  if (!s.doubaoApiKey) return null
  const model = s.doubaoModel || DEFAULT_MODEL
  const image = await blobToDataUrl(await downscaleForAi(photo))
  try {
    return await identifyWith(image, model, s)
  } catch (e) {
    // 默认走便宜的 lite；它返回非法/解析失败时降级到 pro 重试一次，疑难图不丢准；
    // 用户手动指定过模型则不自动降级
    if (s.doubaoModel) throw e
    return identifyWith(image, FALLBACK_MODEL, s)
  }
}

async function identifyWith(image: string, model: string, s: Settings): Promise<AiGuess> {
  const base = proxyBase(s)
  let resp: Response
  try {
    resp = await fetch(arkUrl(base, '/chat/completions'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${s.doubaoApiKey}`,
      },
      body: JSON.stringify({
        model,
        // 实测（tools/bench）：关深度思考 25~50s→1~3s（模型不再生成数百个隐藏推理 token），
        // 识别结果与思考模式逐字段一致；detail:'low' 配合 1024px 小图，图像 token 减半
        thinking: { type: 'disabled' },
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: IDENTIFY_PROMPT,
              },
              { type: 'image_url', image_url: { url: image, detail: 'low' } },
            ],
          },
        ],
      }),
    })
  } catch {
    throw new Error('网络请求失败（无法连接 AI 代理）')
  }
  if (!resp.ok) {
    let detail = ''
    try {
      const j = await resp.json()
      detail = j?.error?.message || j?.error || ''
    } catch {
      /* ignore */
    }
    if (resp.status === 401) throw new Error(detail || '口令 / API Key 不对，请检查设置页')
    throw new Error(`AI 接口返回 ${resp.status}` + (detail ? `：${detail}` : ''))
  }
  const data = await resp.json()
  const text: string = data?.choices?.[0]?.message?.content ?? ''
  const m = text.match(/\{[\s\S]*\}/)
  if (!m) throw new Error('AI 没有返回可解析的结果')
  let raw: Record<string, unknown>
  try {
    raw = JSON.parse(m[0])
  } catch {
    throw new Error('AI 返回的结果格式不对')
  }
  {
    // 白名单校验：非法 category/season 丢弃；styles/colors 过滤到约定词表，
    // 防止模型自由发挥（如"浅裸粉色"）导致筛选器和标签体系失效
    const guess: AiGuess = {}
    if (VALID_CATEGORIES.includes(raw.category as Category)) guess.category = raw.category as Category
    // 子类必须是 category 名下的合法 key，否则丢弃（防模型自由发挥）
    if (typeof raw.subtype === 'string' && guess.category && SUBTYPES[guess.category]?.some((s) => s.key === raw.subtype)) {
      guess.subtype = raw.subtype
    }
    if (VALID_SEASONS.includes(raw.season as Season)) guess.season = raw.season as Season
    if (Array.isArray(raw.colors)) {
      const rawColors = raw.colors.map(String)
      const standard = rawColors.filter((c) => STANDARD_COLORS.includes(c))
      // 全都不在色表时保留原值兜底（颜色在衣柜里是自由文本，有总比没有强）
      guess.colors = (standard.length ? standard : rawColors).slice(0, 3)
    }
    if (Array.isArray(raw.styles)) {
      const valid = raw.styles.map(String).filter((t) => (STYLE_TAGS as readonly string[]).includes(t))
      guess.styles = valid.slice(0, 2)
    }
    if (raw.brand) guess.brand = String(raw.brand)
    if (raw.material) guess.material = String(raw.material)
    // 一个有效字段都没有等于没识别出来：抛错让默认 lite 降级到 pro 重试
    if (!Object.keys(guess).length) throw new Error('AI 返回的字段都不可用')
    return guess
  }
}

/** 用 Seedream 把衣服抠到纯白背景上；返回新的图片 Blob */
export async function removeBackground(photo: Blob, s: Settings): Promise<Blob> {
  if (!s.doubaoApiKey) throw new Error('未填写 API Key')
  const base = proxyBase(s)
  // 上传前先压到 1024px（约 100KB）：实测（tools/bench/bg-speed）生成耗时与输入尺寸无关
  // （39~51s 全程波动内）、1024px 与 3024px 输入的出图质量肉眼无差；而 3~12MB 原图 base64
  // 经手机上行 + 网关整包缓冲转发要多花数秒~十几秒。生图计费只按输出 token（1K=3888）
  // 和输入张数计，压缩不省 token 也不损质量，纯省上传段。
  const image = await blobToDataUrl(await downscaleForAi(photo))
  let resp: Response
  try {
    resp = await fetch(arkUrl(base, '/images/generations'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${s.doubaoApiKey}`,
      },
      body: JSON.stringify({
        // flash 0.12 元/张（pro 0.30），同接口实测出图质量无差，速度还快一倍
        model: s.bgModel || 'doubao-seedream-5-0-flash',
        prompt: '去掉背景，只保留这件衣物/鞋/包，让衣物呈熨烫平整、平铺的效果（去除褶皱），放在纯白色背景正中，背景必须干净纯白，不要有阴影、灰块、渐变或任何杂色，保持款式、颜色、图案细节完全不变，不要添加任何东西',
        image,
        response_format: 'b64_json',
        size: '1K',
        watermark: false,
      }),
    })
  } catch {
    throw new Error('网络请求失败（无法连接 AI 代理）')
  }
  if (!resp.ok) {
    let detail = ''
    try {
      const j = await resp.json()
      detail = j?.error?.message || ''
    } catch {
      /* ignore */
    }
    throw new Error(`去背景接口返回 ${resp.status}` + (detail ? `：${detail}` : ''))
  }
  const data = await resp.json()
  const b64: string | undefined = data?.data?.[0]?.b64_json
  if (!b64) throw new Error('去背景没有返回图片')
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  // 统一画幅：裁掉四周白边、居中等比缩放，保证衣柜格子里所有衣服显示大小一致
  return normalizeCutout(new Blob([bytes], { type: 'image/jpeg' }))
}
