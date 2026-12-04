// TVplas yedek yazıcı (2026-11-25 kullanıcı: "haberlerin TVplas formatında yazılmaya devam etmesi için GitHub üzerinde ikinci bir yedek yazıcı kur")
// Asıl yazıcı Hetzner sunucusundadır (/haber/tvplas_tum.json). O durursa (son yazdığı Kıbrıs haberi 90 dakikadan eski ve
// akışta daha yeni haber varsa) bu betik yazılmamış Kıbrıs haberlerini kaynağından okur, yapay zekâ ile TVplas Haber
// formatında (Google Gemini API, depo sırrı GEMINI_API_KEY) yeniden yazar ve tvplas_yedek.json'a koyar. Portal bu dosyayı sunucunun yazılarıyla birlikte okur.
// 2026-11-29: Güney menüsünün haberlerini de yazar (Rum basını RSS akışları, aşağıda GUNEY_KAYNAK).
// Kullanım: node .github/yedek_yazici.mjs tvplas_yedek.json   (DENEME=1: 1 Kıbrıs + 1 Güney haberi yazar, günlüğe döker, dosyaya yazmaz)
import fs from "node:fs";
import { execFileSync } from "node:child_process";

const API = "https://script.google.com/macros/s/AKfycbxB5rIkSgfjGzjRGLnAyvz72DFYdCCpEc2PtzZo5xxS65w5SrEeNZltzILxQG7FUetUIg/exec";
const SUNUCU = "https://2-29-142-134.sslip.io/haber/tvplas_tum.json";
// 2026-11-25: GitHub Models 30 Temmuz 2026'da kapandı; yazıcı sunucudaki gibi Google Gemini API'sini kullanır (depo sırrı GEMINI_API_KEY)
// 2026-11-29: kotası dolan ya da yoğun olan modelin yerine sıradaki denenir (sunucunun kullandığı gemini-3.1-flash-lite dahil)
const MODELLER = ["gemini-3.8-flash", "gemini-flash-latest", "gemini-3.1-flash-lite", "gemini-flash-lite-latest", "gemini-2.5-flash", "gemini-2.5-flash-lite", "gemma-4-31b-it"];
const KIBRIS_TUR = new Set(["Haber sitesi", "Arama"]);
const DURMA_DK = 90, TUR_BASINA = 6, SAKLA_GUN = 3, EN_COK = 220;
// 2026-11-29 kullanıcı: "güney haberleri çıkmıyor" -> Güney menüsünün kaynağı (In-Cyprus vb.) Google sunucularına 403 veriyor,
// sunucudaki yazıcı da Güney için hiç yazı üretmiyor. Bu betik Rum basınının RSS akışlarını doğrudan okur, yalnızca Güney Kıbrıs
// haberlerini alır, Türkçeye çevirip TVplas formatında yazar (kat: "Güney"). Sunucu çalışsa da çalışmasa da her turda çalışır.
const GUNEY_TUR = 5, GUNEY_SAAT = 24;
const GUNEY_KAYNAK = [
  { ad: "Cyprus Mail", url: "https://cyprus-mail.com/feed/", al: k => k.some(c => /^Cyprus (News|Business News)$/i.test(c)) },
  { ad: "Phileleftheros", url: "https://www.philenews.com/feed/", al: k => k.some(c => /ΑΣΤΥΝΟΜΙΚΑ|ΚΥΠΡ|ΠΟΛΙΤΙΚΗ|ΚΟΙΝΩΝΙΑ|ΟΙΚΟΝΟΜΙΑ|ΥΓΕΙΑ/.test(c)) && !k.some(c => /ΑΠΟΨΕΙΣ|ΑΡΘΡΑ|ΠΑΡΕΜΒΑΣΕΙΣ|Ελεύθερες Γνώμες|ΔΙΕΘΝΗ/.test(c)) },
  { ad: "Alpha News", url: "https://www.alphanews.live/feed/", al: k => k.includes("Κύπρος") && !k.some(c => /Απόψεις|Ανάλυση|Podcast/.test(c)) },
  { ad: "Politis", url: "https://politis.com.cy/feed/", al: k => k.some(c => /Κόμματα|Αστυνομικ|Κοινωνία|Κυπριακό|Πολιτική|Παιδεία|Υγεία|Οικονομία|Επαρχίες/.test(c)) }
];
const SON_DAKIKA = 15;   // bir turda yeni yazıya bu kadar dakikadan sonra başlanmaz (iş 25 dakikada kesilir)
const DOSYA = process.argv[2] || "tvplas_yedek.json";
const DENEME = !!process.env.DENEME;
const TOKEN = process.env.GEMINI_API_KEY;

// Portaldaki kimlik() ile aynı (tvplas.html)
function kimlik(h) {
  const s = String(h.gl || h.l || ("tv:" + h.b));
  let x = 5381;
  for (let i = 0; i < s.length; i++) x = (Math.imul(x, 33) + s.charCodeAt(i)) | 0;
  return (x >>> 0).toString(36);
}

async function getir(url, ms = 20000, secenek = {}) {
  const r = await fetch(url, { ...secenek, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(url + " → " + r.status);
  return r;
}

const ADLAR = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", hellip: "…", ndash: "–", mdash: "—",
  ccedil: "ç", Ccedil: "Ç", ouml: "ö", Ouml: "Ö", uuml: "ü", Uuml: "Ü", acirc: "â", Acirc: "Â", icirc: "î", ucirc: "û" };
const coz = s => s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&([a-z]+);/gi, (m, a) => ADLAR[a] ?? m);
const temizle = s => coz(s.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
const COP = /çerez|cookie|tüm hakları|abone ol|whatsapp|telegram|instagram|facebook'ta|twitter|e-posta adresiniz|yorum yap|reklam|copyright|©|okumaya devam|ilgili haber/i;

// Kaynak sayfadan haberin paragrafları ve fotoğrafı
function sayfaOku(html) {
  html = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<!--[\s\S]*?-->/gi, "");
  const foto = (html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)/i) || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image/i) || [])[1] || "";
  const pler = alan => [...alan.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)].map(m => temizle(m[1])).filter(t => t.length >= 40 && !COP.test(t));
  const makaleler = (html.match(/<article[\s\S]*?<\/article>/gi) || []).sort((a, b) => b.length - a.length);
  let p = makaleler.length ? pler(makaleler[0]) : [];
  if (p.join(" ").length < 300) p = pler(html);
  const gorulen = new Set();
  p = p.filter(t => !gorulen.has(t) && gorulen.add(t));
  let toplam = 0;
  p = p.filter(t => (toplam += t.length) <= 7000);
  return { p, foto: coz(foto) };
}

async function kaynakMetni(h) {
  let p = [], foto = "";
  try {
    const html = await (await getir(h.l, 20000, { headers: { "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36", "Accept-Language": "tr-TR,tr;q=0.9" } })).text();
    ({ p, foto } = sayfaOku(html));
  } catch (e) { console.log("  kaynak okunamadı:", e.message); }
  if (p.join(" ").length < 300) {
    try {
      const o = await (await getir(API + "?islem=ozet&u=" + encodeURIComponent(h.l), 30000)).json();
      const q = (o.paragraflar || []).map(s => String(s).trim()).filter(Boolean);
      if (q.join(" ").length > p.join(" ").length) p = q;
      foto = foto || o.g || "";
    } catch (e) { console.log("  özet alınamadı:", e.message); }
  }
  if (p.join(" ").length < (h.o || "").length) p = [h.o];
  return { metin: p.join("\n\n"), foto };
}

const SISTEM = `Sen TVplas Haber'in editörüsün. Sana verilen kaynak haberi TVplas Haber formatında, Türkçe olarak yeniden yazarsın.
Kurallar:
- Olguları değiştirme: kişi adları, unvanlar, kurumlar, sayılar, tarihler, yerler ve alıntılar kaynaktaki gibi kalır.
- Kaynakta olmayan hiçbir bilgi, tahmin ya da yorum ekleme.
- Kaynak haber sitesinin, gazetenin ya da muhabirin adını yazma; "habere göre", "sitemize konuşan" gibi ifadeler kullanma.
- Metni kopyalama, kendi cümlelerinle yeniden yaz. Doğrudan alıntılar tırnak içinde aynen kalabilir.
- Başlık (b): en çok 100 karakter, normal yazımla (tamamı büyük harf değil), tıklama tuzağı olmadan.
- Spot (s): haberin özünü veren 1-2 cümle.
- Paragraflar (p): haberin bütün ayrıntılarını veren 4-7 paragraf, her paragraf 2-4 cümle. Kaynaktaki her olguyu, sayıyı, adı,
  açıklamayı ve alıntıyı aktar; kısaltma ve özetleme yapma. Haber doyurucu ve eksiksiz olmalı (kaynak yeterince uzunsa toplam en az 1500 harf),
  ama uzatmak için kaynakta olmayan bilgi ekleme.
- Neden önemli? (n): haberin okur için önemini anlatan 2-3 kısa madde.
Yalnızca şu biçimde JSON ver: {"b":"...","s":"...","p":["..."],"n":["..."]}`;

// Güney: kaynak Rum basınıdır (Yunanca ya da İngilizce); haber Türkçeye çevrilerek Kıbrıs Türk basınının kullandığı adlarla yazılır
const GUNEY_EK = `
Bu haber Güney Kıbrıs'taki Rum basınından alınmıştır; kaynak Yunanca ya da İngilizce olabilir. Haberi eksiksiz biçimde Türkçeye çevirerek yaz.
- Kıbrıs Türk basınının kullandığı adları kullan: "Kıbrıs Cumhuriyeti/Cyprus/Κύπρος" hükûmeti için "Rum Yönetimi", ülke için "Güney Kıbrıs";
  Rum lider için "Rum Yönetimi Başkanı" (ör. Nikos Hristodulidis), bakanlar için "Rum ... Bakanı"; Rum milletvekilleri için "Rum Temsilciler Meclisi".
- Yer adlarının Türkçesini yaz: Limasol, Larnaka, Baf, Lefkoşa'nın güneyi, Ayia Napa, Pafos yerine Baf, Lemesos yerine Limasol.
- Rum kişi adlarını Türkçe okunuşuyla yaz (ör. Christodoulides → Hristodulidis).`;

class SinirAsildi extends Error {}

// Modelin yanıtındaki JSON: düz JSON, ```json bloğu ya da metnin içindeki ilk geçerli {"b": ...} nesnesi
function jsonBul(s) {
  const dene = t => { try { const x = JSON.parse(t); return x && typeof x === "object" && x.b ? x : null; } catch { return null; } };
  let x = dene(s.trim());
  if (x) return x;
  for (const m of s.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) if ((x = dene(m[1]))) return x;
  const ac = [...s.matchAll(/\{/g)].map(m => m.index).slice(0, 40), kapa = [...s.matchAll(/\}/g)].map(m => m.index).reverse().slice(0, 40);
  for (const i of ac) for (const j of kapa) if (j > i && (x = dene(s.slice(i, j + 1)))) return x;
  throw new Error("JSON bulunamadı: " + s.slice(0, 120).replace(/\s+/g, " "));
}

const bekle = ms => new Promise(r => setTimeout(r, ms));

// Bu turda sınırına takılan ya da bulunamayan model bir daha denenmez (her haberde boşuna beklenmesin)
const OLU = new Set();

async function yaz(h, metin, ek = "") {
  const kullanici = "Başlık: " + h.b + "\nTarih: " + h.t + "\n\nHaber metni:\n" + metin;
  const sistem = SISTEM + ek;
  let son, sinir = 0;
  for (const model of MODELLER) {
    if (OLU.has(model)) { sinir++; continue; }
    // Gemma modelleri sistem talimatını ve JSON kipini desteklemez: talimat isteğin başına eklenir
    const gemma = model.startsWith("gemma");
    for (let deneme = 1; deneme <= 3; deneme++) {
      let r, govde;
      try {
        r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent", {
          method: "POST", signal: AbortSignal.timeout(150000),
          headers: { "x-goog-api-key": TOKEN, "Content-Type": "application/json" },
          body: JSON.stringify({
            ...(gemma ? {} : { systemInstruction: { parts: [{ text: sistem }] } }),
            contents: [{ role: "user", parts: [{ text: (gemma ? sistem + "\n\n" : "") + kullanici }] }],
            generationConfig: { temperature: 0.3, maxOutputTokens: 8192, ...(gemma ? {} : { responseMimeType: "application/json" }) } })
        });
        govde = await r.text();
      } catch (e) { son = new Error(model + ": " + e.message); console.log("    " + son.message); break; }
      if (r.status === 429) { sinir++; OLU.add(model); son = new Error(model + " sınırı: " + govde.slice(0, 200).replace(/\s+/g, " ")); console.log("    " + son.message); break; }
      if (r.status === 404) { sinir++; OLU.add(model); son = new Error(model + " bulunamadı"); console.log("    " + son.message); break; }
      if (r.status >= 500 && deneme < 3) { console.log("    " + model + " → " + r.status + ", " + (deneme * 20) + " sn sonra yeniden"); await bekle(deneme * 20000); continue; }
      if (!r.ok) { son = new Error(model + " → " + r.status + " " + govde.slice(0, 200).replace(/\s+/g, " ")); console.log("    " + son.message); break; }
      let x;
      try {
        const icerik = (JSON.parse(govde).candidates?.[0]?.content?.parts || []).filter(p => !p.thought).map(p => p.text || "").join("");
        x = jsonBul(icerik);
      } catch (e) { son = new Error(model + ": yanıt okunamadı (" + e.message + ")"); console.log("    " + son.message); break; }
      const p = (x.p || []).map(s => String(s).trim()).filter(Boolean), n = (x.n || []).map(s => String(s).trim()).filter(Boolean);
      if (!x.b || !x.s || !p.length) { son = new Error(model + ": eksik yanıt"); console.log("    " + son.message); break; }
      return { b: String(x.b).trim(), s: String(x.s).trim(), p, n, model };
    }
  }
  // bütün modeller sınırdaysa bu tur durur (sonraki haberler de yazılamaz)
  if (sinir === MODELLER.length) throw new SinirAsildi(son.message);
  throw son;
}

// ---- Güney: Rum basınının RSS akışları ----
const UA = { "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36", "Accept-Language": "el-GR,el;q=0.9,en;q=0.8" };
const cdata = s => (s || "").replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, "$1");
const etiket = (x, ad) => cdata((x.match(new RegExp("<" + ad + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + ad + ">", "i")) || [])[1] || "");
const htmlParagraf = html => {
  html = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<figure[\s\S]*?<\/figure>/gi, "");
  let p = [...html.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)].map(m => temizle(m[1])).filter(t => t.length >= 25 && !COP.test(t));
  if (!p.length) p = [temizle(html)].filter(t => t.length >= 25);
  let toplam = 0;
  return p.filter(t => (toplam += t.length) <= 7000);
};

async function guneyAkis() {
  const sinir = new Date(Date.now() - GUNEY_SAAT * 3600000).toISOString();
  const kaynaklar = await Promise.all(GUNEY_KAYNAK.map(async k => {
    try {
      const xml = await (await getir(k.url, 20000, { headers: UA })).text();
      const ogeler = [...xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi)].map(m => m[0]).map(x => {
        const kat = [...x.matchAll(/<category[^>]*>([\s\S]*?)<\/category>/gi)].map(m => coz(cdata(m[1])).trim());
        const tarih = new Date(etiket(x, "pubDate") || etiket(x, "dc:date"));
        const icerik = etiket(x, "content:encoded");
        const foto = (x.match(/<enclosure[^>]+url=["']\s*([^"']+)/i) || x.match(/<media:content[^>]+url=["']\s*([^"']+)/i) || icerik.match(/<img[^>]+src=["']([^"']+)/i) || [])[1] || "";
        return { b: temizle(coz(etiket(x, "title"))), l: temizle(etiket(x, "link")), t: isNaN(tarih) ? "" : tarih.toISOString(), kat,
          icerik, ozet: temizle(etiket(x, "description")), g: coz(foto.trim()), k: k.ad };
      }).filter(h => h.b && /^https?:/i.test(h.l) && h.t >= sinir && k.al(h.kat));
      console.log("  Güney kaynağı", k.ad + ":", ogeler.length, "haber");
      return ogeler;
    } catch (e) { console.log("  Güney kaynağı", k.ad, "okunamadı:", e.message); return []; }
  }));
  // kaynaklar sırayla harmanlanır (her turda tek kaynağın haberleri dolmasın), her kaynakta en yeniler önce
  kaynaklar.forEach(l => l.sort((a, b) => b.t.localeCompare(a.t)));
  const sira = [];
  for (let i = 0; kaynaklar.some(l => i < l.length); i++) for (const l of kaynaklar) if (i < l.length) sira.push(l[i]);
  return sira;
}

async function guneyMetni(h) {
  let p = htmlParagraf(h.icerik || ""), foto = h.g;
  if (p.join(" ").length < 400) {
    try {
      const s = sayfaOku(await (await getir(h.l, 20000, { headers: UA })).text());
      if (s.p.join(" ").length > p.join(" ").length) p = s.p;
      foto = foto || s.foto;
    } catch (e) { console.log("  kaynak okunamadı:", e.message); }
  }
  if (p.join(" ").length < h.ozet.length) p = [h.ozet];
  return { metin: p.join("\n\n"), foto };
}

async function main() {
  if (!TOKEN) { console.log("GEMINI_API_KEY depo sırrı tanımlı değil: yedek yazıcı çalışmıyor (Settings → Secrets and variables → Actions)"); return; }
  const simdi = Date.now();
  const eski = fs.existsSync(DOSYA) ? JSON.parse(fs.readFileSync(DOSYA, "utf8")) : { haberler: [] };
  // 2026-12-02: Apps Script akışı ara sıra 60 sn içinde cevap vermiyor, iş "TimeoutError" ile başarısız olup e-posta gidiyordu.
  // Bir kez daha denenir; yine gelmezse Kıbrıs bu tur atlanır (sonraki tur telafi eder), Güney yine yazılır, iş başarısız sayılmaz.
  let veri = {};
  for (let deneme = 1; deneme <= 2; deneme++) {
    try { veri = await (await getir(API + "?ziyaret=0", 90000)).json(); break; }
    catch (e) {
      console.log("haber akışı okunamadı (" + deneme + ". deneme):", e.message);
      if (deneme < 2) await bekle(15000); else console.log("Kıbrıs bu tur atlandı, sonraki turda yazılır");
    }
  }
  const ham = (veri.haberler || []).filter(h => KIBRIS_TUR.has(h.tur) && /^https?:/i.test(h.l || "")).sort((a, b) => (b.t || "").localeCompare(a.t || ""));
  let sunucu = [];
  try { sunucu = (await (await getir(SUNUCU)).json()).haberler || []; } catch (e) { console.log("sunucu okunamadı:", e.message); }
  const sunucuKapsar = new Set(sunucu.flatMap(x => x.u || []));
  const sonSunucu = sunucu.filter(x => x.kat === "Kıbrıs").map(x => x.t || "").sort().pop() || "";
  const esik = new Date(simdi - DURMA_DK * 60000).toISOString();
  const durdu = !sonSunucu || (sonSunucu < esik && ham.some(h => (h.t || "") > sonSunucu));
  console.log("sunucunun son Kıbrıs yazısı:", sonSunucu || "yok", "· akışın en yenisi:", ham[0]?.t, "· sunucu durmuş:", durdu);

  // eskiyen ve sunucunun sonradan yazdığı yedek haberler atılır
  const sinir = new Date(simdi - SAKLA_GUN * 86400000).toISOString();
  let liste = (eski.haberler || []).filter(x => (x.t || "") >= sinir && !(x.u || []).some(k => sunucuKapsar.has(k)));
  const yazilan = new Set(liste.flatMap(x => x.u || []));

  const adaylar = DENEME ? ham.slice(0, 1)
    : !durdu ? []
    : ham.filter(h => (h.t || "") > sonSunucu && !sunucuKapsar.has(kimlik(h)) && !yazilan.has(kimlik(h))).slice(0, TUR_BASINA);
  console.log("yazılacak Kıbrıs:", adaylar.length);

  const yeni = [];
  let model = eski.model || "";
  const vakitVar = () => Date.now() - simdi < SON_DAKIKA * 60000;

  // Güney (Rum basını): sunucu bu menüye yazmadığı için her turda
  const guneyAday = (await guneyAkis()).filter(h => !yazilan.has("gn-" + kimlik(h))).slice(0, DENEME ? 1 : GUNEY_TUR);
  console.log("yazılacak Güney:", guneyAday.length);
  for (const h of guneyAday) {
    if (!vakitVar()) { console.log("süre doldu, kalanlar sonraki turda"); break; }
    console.log("• Güney", h.t, h.k, h.b);
    try {
      const { metin, foto } = await guneyMetni(h);
      if (metin.length < 150) { console.log("  ✗ metin çok kısa"); continue; }
      const y = await yaz(h, metin, GUNEY_EK);
      model = y.model;
      const id = "gn-" + kimlik(h), g = foto || "";
      yeni.push({ id, kat: "Güney", b: y.b, s: y.s, p: y.p, n: y.n, t: h.t, g, gk: g ? "Fotoğraf: " + h.k : "", u: [id] });
      yazilan.add(id);
      console.log("  ✓", y.b, "(" + [y.s, ...y.p].join(" ").length + " harf, " + y.model + ")");
    } catch (e) {
      console.log("  ✗", e.message);
      if (e instanceof SinirAsildi) break;
    }
  }

  for (const h of adaylar) {
    if (!vakitVar()) { console.log("süre doldu, kalanlar sonraki turda"); break; }
    console.log("•", h.t, h.b);
    try {
      const { metin, foto } = await kaynakMetni(h);
      const y = await yaz(h, metin);
      model = y.model;
      const g = h.g || foto || "";
      yeni.push({ id: "gh-" + kimlik(h), kat: "Kıbrıs", b: y.b, s: y.s, p: y.p, n: y.n, t: h.t, g, gk: g ? "Fotoğraf: " + h.k : "", u: [kimlik(h)] });
      console.log("  ✓", y.b, "(" + [y.s, ...y.p].join(" ").length + " harf, " + y.model + ")");
    } catch (e) {
      console.log("  ✗", e.message);
      if (e instanceof SinirAsildi) break;
    }
  }
  if (DENEME) { console.log(JSON.stringify(yeni, null, 1)); return; }

  liste = [...yeni, ...liste].sort((a, b) => (b.t || "").localeCompare(a.t || "")).slice(0, EN_COK);
  const onceki = JSON.stringify(eski.haberler || []);
  if (fs.existsSync(DOSYA) && JSON.stringify(liste) === onceki) { console.log("değişiklik yok"); if (!fs.existsSync(HAFIF)) hafifYaz(eski); return; }
  const cikti = { guncel: new Date().toISOString(), model, haberler: liste };
  fs.writeFileSync(DOSYA, JSON.stringify(cikti, null, 1) + "\n");
  hafifYaz(cikti);
  console.log("kaydedildi:", liste.length, "haber");
}

// 2026-12-04 kullanıcı: "Evet, onu da küçült" — portalın ilk açılışı hızlansın. Ana dosya bu betiğin hafızası olduğu için aynen kalır;
// portal tvplas_yedek_hafif.json okur: her bölümün en yeni HAFIF_ADET haberi + kalanların yalnızca kaynak kimlikleri (ku)
// (portal menüleri en çok 24 haber gösterir; ku, yazılmış haberin ham akış kopyasını gizlemeye yeter).
const HAFIF = DOSYA.replace(/\.json$/, "") + "_hafif.json", HAFIF_ADET = 40;
function hafifYaz(veri) {
  const sayac = {}, secilen = [], ku = new Set();
  for (const x of [...(veri.haberler || [])].sort((a, b) => (b.t || "").localeCompare(a.t || ""))) {
    sayac[x.kat] = (sayac[x.kat] || 0) + 1;
    if (sayac[x.kat] <= HAFIF_ADET) secilen.push(x); else (x.u || []).forEach(k => ku.add(k));
  }
  secilen.forEach(x => (x.u || []).forEach(k => ku.delete(k)));
  fs.writeFileSync(HAFIF, JSON.stringify({ guncel: veri.guncel, model: veri.model, haberler: secilen, ku: [...ku].sort() }));
  // iş akışının "kaydet" adımı yalnızca tvplas_yedek.json'u ekliyor (iş akışı dosyası depo anahtarıyla değiştirilemiyor);
  // hafif kopya burada sahnelenir, aynı commit'e girer
  if (process.env.GITHUB_ACTIONS) try { execFileSync("git", ["add", HAFIF]); } catch (e) { console.log("hafif kopya eklenemedi:", e.message); }
}

main().catch(e => { console.error(e); process.exit(1); });
