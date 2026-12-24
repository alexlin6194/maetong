const appBase = new URL('.', document.currentScript.src);
const elements = {
  recordButton: document.querySelector('#recordButton'), recordLabel: document.querySelector('#recordLabel'),
  status: document.querySelector('#status'), result: document.querySelector('#result'),
  taigiText: document.querySelector('#taigiText'), transcript: document.querySelector('#transcript'),
  backTranslation: document.querySelector('#backTranslation'), audioSource: document.querySelector('#audioSource'),
  safetyNote: document.querySelector('#safetyNote'), audio: document.querySelector('#audio'),
  playButton: document.querySelector('#playButton'), againButton: document.querySelector('#againButton'), copyButton: document.querySelector('#copyButton'), history: document.querySelector('#history'), historyList: document.querySelector('#historyList')
};


const I18N = {
  zh: { history:'最近翻譯', copy:'複製這句', copied:'已複製', tooShort:'錄太短了，請說完整一句再按停止', dirToElder:'我說給阿公阿嬤聽', dirToMe:'阿公阿嬤說給我聽', forMe:'給我聽', playMine:'播放譯文', eyebrow:'外籍看護 × 台灣長輩', lead:'用你熟悉的語言說，幫你變成阿公阿嬤聽得懂的親切台語。', tip:'建議說一個完整句子，醫藥資訊請講清楚。', forElder:'給長輩聽', done:'轉好了', play:'播放慢速大聲版', heard:'我聽到', meaning:'華語意思', voice:'聲音', again:'再說一句', footer:'照護溝通輔助工具，不取代醫療判斷。藥名、劑量與症狀請再次確認。', start:'開始說話', stop:'說完請再按一次', press:'按下面按鈕開始說話', listening:'正在聽你說話…', converting:'正在聽懂意思、轉成台語…', failed:'沒成功', human:'真人錄音', synth:'台語語音合成', note:'請注意', ready:'完成，可以播放給長輩聽', recordFail:'無法錄音', playFail:'無法播放', lineAccount:'LINE 官方帳號' },
  id: { history:'Terjemahan terakhir', copy:'Salin kalimat ini', copied:'Tersalin', tooShort:'Terlalu singkat, ucapkan satu kalimat lengkap', dirToElder:'Saya bicara ke kakek-nenek', dirToMe:'Kakek-nenek bicara ke saya', forMe:'Untuk saya', playMine:'Putar terjemahan', eyebrow:'Perawat asing × Lansia Taiwan', lead:'Bicara dengan bahasa Anda, kami ubah menjadi bahasa Taiwan yang mudah dipahami kakek-nenek.', tip:'Ucapkan satu kalimat lengkap. Sebutkan obat dan dosis dengan jelas.', forElder:'Untuk didengar lansia', done:'Selesai', play:'Putar pelan & keras', heard:'Yang saya dengar', meaning:'Artinya', voice:'Suara', again:'Bicara lagi', footer:'Alat bantu komunikasi perawatan, bukan pengganti penilaian medis. Periksa kembali nama obat, dosis, dan gejala.', start:'Mulai bicara', stop:'Tekan lagi jika selesai', press:'Tekan tombol di bawah untuk bicara', listening:'Sedang mendengarkan…', converting:'Memahami dan mengubah ke bahasa Taiwan…', failed:'Gagal', human:'Rekaman manusia', synth:'Suara Taiwan (sintesis)', note:'Perhatian', ready:'Selesai, putar untuk lansia', recordFail:'Tidak bisa merekam', playFail:'Tidak bisa memutar', lineAccount:'Akun resmi LINE' },
  vi: { history:'Bản dịch gần đây', copy:'Sao chép câu này', copied:'Đã sao chép', tooShort:'Quá ngắn, hãy nói trọn một câu', dirToElder:'Tôi nói cho ông bà nghe', dirToMe:'Ông bà nói cho tôi nghe', forMe:'Cho tôi nghe', playMine:'Phát bản dịch', eyebrow:'Điều dưỡng nước ngoài × Người cao tuổi Đài Loan', lead:'Nói bằng ngôn ngữ của bạn, chúng tôi chuyển thành tiếng Đài Loan thân thiện cho ông bà dễ hiểu.', tip:'Hãy nói một câu trọn vẹn. Nói rõ tên thuốc và liều dùng.', forElder:'Cho ông bà nghe', done:'Đã chuyển xong', play:'Phát chậm & to', heard:'Tôi nghe được', meaning:'Ý nghĩa', voice:'Giọng nói', again:'Nói câu khác', footer:'Công cụ hỗ trợ giao tiếp chăm sóc, không thay thế đánh giá y tế. Hãy kiểm tra lại tên thuốc, liều dùng và triệu chứng.', start:'Bắt đầu nói', stop:'Nói xong bấm lại', press:'Bấm nút bên dưới để nói', listening:'Đang nghe bạn nói…', converting:'Đang hiểu và chuyển sang tiếng Đài Loan…', failed:'Không thành công', human:'Giọng người thật', synth:'Giọng Đài Loan tổng hợp', note:'Lưu ý', ready:'Xong, phát cho ông bà nghe', recordFail:'Không ghi âm được', playFail:'Không phát được', lineAccount:'Tài khoản LINE chính thức' },
  th: { history:'คำแปลล่าสุด', copy:'คัดลอกประโยคนี้', copied:'คัดลอกแล้ว', tooShort:'สั้นเกินไป พูดให้ครบประโยค', dirToElder:'ฉันพูดให้คุณตาคุณยายฟัง', dirToMe:'คุณตาคุณยายพูดให้ฉันฟัง', forMe:'สำหรับฉันฟัง', playMine:'เล่นคำแปล', eyebrow:'ผู้ดูแลต่างชาติ × ผู้สูงอายุไต้หวัน', lead:'พูดภาษาของคุณ เราจะแปลงเป็นภาษาไต้หวันที่เป็นมิตรให้คุณตาคุณยายเข้าใจ', tip:'พูดให้ครบหนึ่งประโยค บอกชื่อยาและขนาดยาให้ชัดเจน', forElder:'ให้ผู้สูงอายุฟัง', done:'เสร็จแล้ว', play:'เล่นช้าและดัง', heard:'ฉันได้ยิน', meaning:'ความหมาย', voice:'เสียง', again:'พูดประโยคอื่น', footer:'เครื่องมือช่วยสื่อสารการดูแล ไม่แทนการวินิจฉัยทางการแพทย์ โปรดตรวจสอบชื่อยา ขนาดยา และอาการอีกครั้ง', start:'เริ่มพูด', stop:'พูดเสร็จกดอีกครั้ง', press:'กดปุ่มด้านล่างเพื่อพูด', listening:'กำลังฟัง…', converting:'กำลังเข้าใจและแปลงเป็นภาษาไต้หวัน…', failed:'ไม่สำเร็จ', human:'เสียงคนจริง', synth:'เสียงไต้หวันสังเคราะห์', note:'ข้อควรระวัง', ready:'เสร็จแล้ว เล่นให้ผู้สูงอายุฟังได้', recordFail:'บันทึกเสียงไม่ได้', playFail:'เล่นไม่ได้', lineAccount:'บัญชี LINE อย่างเป็นทางการ' },
  ja: { history:"最近の翻訳", copy:"この文をコピー", copied:"コピーしました", tooShort:"短すぎます。文を最後まで話してください", dirToElder:"私がおじいさん・おばあさんに話す", dirToMe:"おじいさん・おばあさんが私に話す", forMe:"私に聞かせて", playMine:"翻訳を再生", eyebrow:"外国人介護者 × 台湾の高齢者", lead:"あなたの言葉で話してください。おじいさん・おばあさんに伝わる親しみやすい台湾語に変えます。", tip:"一文を最後まで話してください。薬の名前と量ははっきりと。", forElder:"高齢者に聞かせる", done:"完了", play:"ゆっくり大きく再生", heard:"聞き取り", meaning:"意味", voice:"声", again:"もう一文話す", footer:"介護コミュニケーション補助ツールです。医療判断の代わりにはなりません。薬名・量・症状を再確認してください。", start:"話し始める", stop:"終わったらもう一度押す", press:"下のボタンを押して話してください", listening:"聞いています…", converting:"理解して台湾語に変えています…", failed:"失敗しました", human:"人の録音", synth:"台湾語音声合成", note:"注意", ready:"完了 — 高齢者に再生できます", recordFail:"録音できません", playFail:"再生できません", lineAccount:"LINE公式アカウント" },
  ko: { history:"최근 번역", copy:"이 문장 복사", copied:"복사됨", tooShort:"너무 짧습니다. 한 문장을 끝까지 말해 주세요", dirToElder:"내가 어르신께 말하기", dirToMe:"어르신이 내게 말하기", forMe:"내가 듣기", playMine:"번역 재생", eyebrow:"외국인 요양보호사 × 대만 어르신", lead:"당신의 언어로 말하면 어르신이 알아듣는 친근한 대만어로 바꿔 드립니다.", tip:"한 문장을 끝까지 말해 주세요. 약 이름과 용량은 또렷하게.", forElder:"어르신께 들려주기", done:"완료", play:"느리고 크게 재생", heard:"들은 내용", meaning:"뜻", voice:"목소리", again:"다른 문장 말하기", footer:"돌봄 소통 보조 도구이며 의료 판단을 대신하지 않습니다. 약 이름, 용량, 증상을 다시 확인하세요.", start:"말하기 시작", stop:"끝나면 다시 누르기", press:"아래 버튼을 눌러 말해 주세요", listening:"듣고 있습니다…", converting:"이해하고 대만어로 바꾸는 중…", failed:"실패", human:"사람 녹음", synth:"대만어 음성 합성", note:"주의", ready:"완료 — 어르신께 재생하세요", recordFail:"녹음할 수 없음", playFail:"재생할 수 없음", lineAccount:"LINE 공식 계정" },
  tl: { history:"Mga huling salin", copy:"Kopyahin ang pangungusap", copied:"Nakopya", tooShort:"Masyadong maikli, sabihin ang buong pangungusap", dirToElder:"Ako ang magsasalita kay lolo/lola", dirToMe:"Si lolo/lola ang magsasalita sa akin", forMe:"Para sa akin", playMine:"I-play ang salin", eyebrow:"Dayuhang caregiver × Matatandang Taiwanese", lead:"Magsalita sa iyong wika at gagawin naming palakaibigang Taiwanese na maiintindihan ni lolo at lola.", tip:"Sabihin ang isang buong pangungusap. Banggitin nang malinaw ang gamot at dosis.", forElder:"Para marinig ng matanda", done:"Tapos na", play:"I-play nang mabagal at malakas", heard:"Narinig ko", meaning:"Kahulugan", voice:"Boses", again:"Magsalita ng iba pa", footer:"Tulong sa komunikasyon ng pag-aalaga, hindi kapalit ng medikal na paghatol. Suriing muli ang gamot, dosis at sintomas.", start:"Simulang magsalita", stop:"Pindutin ulit pag tapos", press:"Pindutin ang button sa ibaba para magsalita", listening:"Nakikinig…", converting:"Inuunawa at ginagawang Taiwanese…", failed:"Nabigo", human:"Boses ng tao", synth:"Sintesis ng boses na Taiwanese", note:"Paalala", ready:"Tapos na — i-play kay lolo/lola", recordFail:"Hindi makapag-record", playFail:"Hindi ma-play", lineAccount:"Opisyal na LINE account" },
  ms: { history:"Terjemahan terkini", copy:"Salin ayat ini", copied:"Disalin", tooShort:"Terlalu pendek, sebut satu ayat penuh", dirToElder:"Saya bercakap kepada datuk/nenek", dirToMe:"Datuk/nenek bercakap kepada saya", forMe:"Untuk saya", playMine:"Main terjemahan", eyebrow:"Penjaga asing × Warga emas Taiwan", lead:"Bercakap dalam bahasa anda, kami tukarkan kepada bahasa Taiwan yang mesra dan difahami datuk nenek.", tip:"Sebut satu ayat penuh. Nyatakan nama ubat dan dos dengan jelas.", forElder:"Untuk didengar warga emas", done:"Siap", play:"Main perlahan & kuat", heard:"Yang saya dengar", meaning:"Maksudnya", voice:"Suara", again:"Cakap ayat lain", footer:"Alat bantu komunikasi penjagaan, bukan pengganti penilaian perubatan. Semak semula nama ubat, dos dan gejala.", start:"Mula bercakap", stop:"Tekan lagi bila selesai", press:"Tekan butang di bawah untuk bercakap", listening:"Sedang mendengar…", converting:"Memahami dan menukar ke bahasa Taiwan…", failed:"Gagal", human:"Rakaman manusia", synth:"Sintesis suara Taiwan", note:"Perhatian", ready:"Siap — mainkan untuk warga emas", recordFail:"Tidak boleh merakam", playFail:"Tidak boleh dimainkan", lineAccount:"Akaun rasmi LINE" },
  my: { history:"နောက်ဆုံးဘာသာပြန်", copy:"ဤစာကြောင်းကို ကူးယူပါ", copied:"ကူးယူပြီး", tooShort:"တိုလွန်းသည်၊ စာကြောင်းအပြည့် ပြောပါ", dirToElder:"ကျွန်ုပ် အဘိုး/အဘွားကို ပြောမည်", dirToMe:"အဘိုး/အဘွား ကျွန်ုပ်ကို ပြောမည်", forMe:"ကျွန်ုပ်အတွက်", playMine:"ဘာသာပြန် ဖွင့်ပါ", eyebrow:"နိုင်ငံခြားပြုစုသူ × ထိုင်ဝမ် သက်ကြီးရွယ်အို", lead:"သင့်ဘာသာစကားဖြင့် ပြောပါ၊ အဘိုး/အဘွား နားလည်သော ထိုင်ဝမ်စကားသို့ ပြောင်းပေးမည်။", tip:"စာကြောင်းတစ်ကြောင်း အပြည့်ပြောပါ။ ဆေးအမည်နှင့် ပမာဏ ရှင်းရှင်းပြောပါ။", forElder:"သက်ကြီးရွယ်အို ကြားရန်", done:"ပြီးပါပြီ", play:"နှေးနှေး ကျယ်ကျယ် ဖွင့်ပါ", heard:"ကြားရသည်မှာ", meaning:"အဓိပ္ပာယ်", voice:"အသံ", again:"နောက်တစ်ကြောင်း ပြောပါ", footer:"ပြုစုဆက်သွယ်ရေး အကူအညီသာဖြစ်ပြီး ဆေးဘက်ဆုံးဖြတ်ချက် အစားမထိုးပါ။ ဆေး၊ ပမာဏ၊ လက္ခဏာ ပြန်စစ်ပါ။", start:"စပြောပါ", stop:"ပြီးလျှင် ထပ်နှိပ်ပါ", press:"အောက်ခလုတ်နှိပ်၍ ပြောပါ", listening:"နားထောင်နေသည်…", converting:"နားလည်၍ ထိုင်ဝမ်စကား ပြောင်းနေသည်…", failed:"မအောင်မြင်", human:"လူအသံ မှတ်တမ်း", synth:"ထိုင်ဝမ်အသံ ပေါင်းစပ်", note:"သတိပြုရန်", ready:"ပြီးပါပြီ — သက်ကြီးရွယ်အိုကို ဖွင့်ပြပါ", recordFail:"အသံသွင်း မရပါ", playFail:"ဖွင့် မရပါ", lineAccount:"LINE တရားဝင် အကောင့်" },
  km: { history:"ការបកប្រែថ្មីៗ", copy:"ចម្លងប្រយោគនេះ", copied:"បានចម្លង", tooShort:"ខ្លីពេក សូមនិយាយពេញមួយប្រយោគ", dirToElder:"ខ្ញុំនិយាយទៅលោកតាលោកយាយ", dirToMe:"លោកតាលោកយាយនិយាយមកខ្ញុំ", forMe:"សម្រាប់ខ្ញុំស្តាប់", playMine:"ចាក់ការបកប្រែ", eyebrow:"អ្នកថែទាំបរទេស × មនុស្សចាស់តៃវ៉ាន់", lead:"និយាយជាភាសារបស់អ្នក យើងនឹងប្តូរទៅភាសាតៃវ៉ាន់ដែលលោកតាលោកយាយយល់។", tip:"និយាយពេញមួយប្រយោគ។ បញ្ជាក់ឈ្មោះថ្នាំនិងកម្រិតឱ្យច្បាស់។", forElder:"ឱ្យមនុស្សចាស់ស្តាប់", done:"រួចរាល់", play:"ចាក់យឺត និងខ្លាំង", heard:"អ្វីដែលខ្ញុំឮ", meaning:"អត្ថន័យ", voice:"សំឡេង", again:"និយាយប្រយោគផ្សេង", footer:"ឧបករណ៍ជំនួយទំនាក់ទំនងថែទាំ មិនជំនួសការវិនិច្ឆ័យវេជ្ជសាស្ត្រទេ។ ពិនិត្យឈ្មោះថ្នាំ កម្រិត និងរោគសញ្ញាម្តងទៀត។", start:"ចាប់ផ្តើមនិយាយ", stop:"ចុចម្តងទៀតពេលចប់", press:"ចុចប៊ូតុងខាងក្រោមដើម្បីនិយាយ", listening:"កំពុងស្តាប់…", converting:"កំពុងយល់និងប្តូរទៅភាសាតៃវ៉ាន់…", failed:"បរាជ័យ", human:"សំឡេងមនុស្សពិត", synth:"សំឡេងតៃវ៉ាន់សំយោគ", note:"ចំណាំ", ready:"រួចរាល់ — ចាក់ឱ្យមនុស្សចាស់ស្តាប់", recordFail:"ថតសំឡេងមិនបាន", playFail:"ចាក់មិនបាន", lineAccount:"គណនី LINE ផ្លូវការ" },
  hi: { history:"हाल के अनुवाद", copy:"यह वाक्य कॉपी करें", copied:"कॉपी हो गया", tooShort:"बहुत छोटा है, पूरा वाक्य बोलें", dirToElder:"मैं दादा-दादी से बोलूँ", dirToMe:"दादा-दादी मुझसे बोलें", forMe:"मेरे लिए", playMine:"अनुवाद चलाएँ", eyebrow:"विदेशी देखभालकर्ता × ताइवानी बुजुर्ग", lead:"अपनी भाषा में बोलें, हम इसे दादा-दादी के समझने वाली दोस्ताना ताइवानी में बदल देंगे।", tip:"एक पूरा वाक्य बोलें। दवा का नाम और मात्रा साफ़ बताएँ।", forElder:"बुजुर्ग को सुनाने के लिए", done:"हो गया", play:"धीरे और ज़ोर से चलाएँ", heard:"मैंने सुना", meaning:"अर्थ", voice:"आवाज़", again:"एक और वाक्य बोलें", footer:"देखभाल संचार सहायता है, चिकित्सा निर्णय का विकल्प नहीं। दवा, मात्रा और लक्षण फिर जाँचें।", start:"बोलना शुरू करें", stop:"ख़त्म होने पर फिर दबाएँ", press:"बोलने के लिए नीचे का बटन दबाएँ", listening:"सुन रहे हैं…", converting:"समझकर ताइवानी में बदल रहे हैं…", failed:"असफल", human:"मानव रिकॉर्डिंग", synth:"ताइवानी आवाज़ संश्लेषण", note:"ध्यान दें", ready:"हो गया — बुजुर्ग को सुनाएँ", recordFail:"रिकॉर्ड नहीं हो सका", playFail:"चल नहीं सका", lineAccount:"LINE आधिकारिक खाता" },
  ne: { history:"भर्खरका अनुवाद", copy:"यो वाक्य प्रतिलिपि गर्नुहोस्", copied:"प्रतिलिपि भयो", tooShort:"धेरै छोटो छ, पूरा वाक्य बोल्नुहोस्", dirToElder:"म हजुरबा/हजुरआमालाई बोल्छु", dirToMe:"हजुरबा/हजुरआमा मलाई बोल्नुहुन्छ", forMe:"मेरो लागि", playMine:"अनुवाद बजाउनुहोस्", eyebrow:"विदेशी हेरचाहकर्ता × ताइवानी वृद्ध", lead:"आफ्नो भाषामा बोल्नुहोस्, हामी हजुरबा/हजुरआमाले बुझ्ने मैत्रीपूर्ण ताइवानीमा बदल्छौं।", tip:"एउटा पूरा वाक्य बोल्नुहोस्। औषधिको नाम र मात्रा स्पष्ट भन्नुहोस्।", forElder:"वृद्धलाई सुनाउन", done:"भयो", play:"बिस्तारै र ठूलो स्वरमा बजाउनुहोस्", heard:"मैले सुनेँ", meaning:"अर्थ", voice:"आवाज", again:"अर्को वाक्य बोल्नुहोस्", footer:"हेरचाह सञ्चार सहायता हो, चिकित्सा निर्णयको विकल्प होइन। औषधि, मात्रा र लक्षण फेरि जाँच्नुहोस्।", start:"बोल्न सुरु गर्नुहोस्", stop:"सकिएपछि फेरि थिच्नुहोस्", press:"बोल्न तलको बटन थिच्नुहोस्", listening:"सुन्दैछ…", converting:"बुझेर ताइवानीमा बदल्दैछ…", failed:"असफल", human:"मानव रेकर्डिङ", synth:"ताइवानी आवाज संश्लेषण", note:"ध्यान दिनुहोस्", ready:"भयो — वृद्धलाई सुनाउनुहोस्", recordFail:"रेकर्ड गर्न सकिएन", playFail:"बजाउन सकिएन", lineAccount:"LINE आधिकारिक खाता" },
  si: { history:"මෑත පරිවර්තන", copy:"මෙම වාක්‍යය පිටපත් කරන්න", copied:"පිටපත් කළා", tooShort:"කෙටි වැඩියි, සම්පූර්ණ වාක්‍යයක් කියන්න", dirToElder:"මම සීයා/ආච්චිට කතා කරමි", dirToMe:"සීයා/ආච්චි මට කතා කරයි", forMe:"මට අසන්න", playMine:"පරිවර්තනය වාදනය කරන්න", eyebrow:"විදේශීය රැකබලාගන්නා × තායිවාන වැඩිහිටියන්", lead:"ඔබේ භාෂාවෙන් කතා කරන්න, සීයා/ආච්චිට තේරෙන මිත්‍රශීලී තායිවාන භාෂාවට හරවමු.", tip:"සම්පූර්ණ වාක්‍යයක් කියන්න. බෙහෙත් නම සහ මාත්‍රාව පැහැදිලිව කියන්න.", forElder:"වැඩිහිටියාට අසන්න", done:"අවසන්", play:"සෙමින් හා ශබ්ද නගා වාදනය කරන්න", heard:"මට ඇසුණේ", meaning:"අර්ථය", voice:"හඬ", again:"තවත් වාක්‍යයක් කියන්න", footer:"රැකවරණ සන්නිවේදන ආධාරයකි, වෛද්‍ය තීරණයට ආදේශකයක් නොවේ. බෙහෙත්, මාත්‍රාව, රෝග ලක්ෂණ නැවත පරීක්ෂා කරන්න.", start:"කතා කිරීම අරඹන්න", stop:"අවසන් වූ පසු නැවත ඔබන්න", press:"කතා කිරීමට පහළ බොත්තම ඔබන්න", listening:"අසමින් සිටී…", converting:"තේරුම් ගෙන තායිවාන භාෂාවට හරවමින්…", failed:"අසාර්ථකයි", human:"මිනිස් පටිගත කිරීම", synth:"තායිවාන හඬ සංස්ලේෂණය", note:"සටහන", ready:"අවසන් — වැඩිහිටියාට වාදනය කරන්න", recordFail:"පටිගත කළ නොහැක", playFail:"වාදනය කළ නොහැක", lineAccount:"LINE නිල ගිණුම" },
  bn: { history:"সাম্প্রতিক অনুবাদ", copy:"এই বাক্যটি কপি করুন", copied:"কপি হয়েছে", tooShort:"খুব ছোট, পুরো বাক্য বলুন", dirToElder:"আমি দাদা-দাদিকে বলব", dirToMe:"দাদা-দাদি আমাকে বলবেন", forMe:"আমার জন্য", playMine:"অনুবাদ চালান", eyebrow:"বিদেশি যত্নকারী × তাইওয়ানি প্রবীণ", lead:"আপনার ভাষায় বলুন, আমরা দাদা-দাদির বোঝার মতো বন্ধুসুলভ তাইওয়ানিতে বদলে দেব।", tip:"একটি পুরো বাক্য বলুন। ওষুধের নাম ও মাত্রা স্পষ্ট বলুন।", forElder:"প্রবীণকে শোনানোর জন্য", done:"হয়ে গেছে", play:"ধীরে ও জোরে চালান", heard:"আমি শুনেছি", meaning:"অর্থ", voice:"কণ্ঠ", again:"আরেকটি বাক্য বলুন", footer:"যত্ন যোগাযোগের সহায়ক, চিকিৎসা সিদ্ধান্তের বিকল্প নয়। ওষুধ, মাত্রা ও উপসর্গ আবার যাচাই করুন।", start:"বলা শুরু করুন", stop:"শেষ হলে আবার চাপুন", press:"বলতে নিচের বোতাম চাপুন", listening:"শুনছি…", converting:"বুঝে তাইওয়ানিতে বদলাচ্ছি…", failed:"ব্যর্থ", human:"মানব রেকর্ডিং", synth:"তাইওয়ানি কণ্ঠ সংশ্লেষণ", note:"নোট", ready:"হয়ে গেছে — প্রবীণকে শোনান", recordFail:"রেকর্ড করা যায়নি", playFail:"চালানো যায়নি", lineAccount:"LINE অফিসিয়াল অ্যাকাউন্ট" },
  ur: { history:"حالیہ ترجمے", copy:"یہ جملہ نقل کریں", copied:"نقل ہو گیا", tooShort:"بہت مختصر ہے، پورا جملہ بولیں", dirToElder:"میں دادا/دادی سے بولوں", dirToMe:"دادا/دادی مجھ سے بولیں", forMe:"میرے لیے", playMine:"ترجمہ چلائیں", eyebrow:"غیر ملکی نگہداشت کنندہ × تائیوانی بزرگ", lead:"اپنی زبان میں بولیں، ہم اسے دادا/دادی کے سمجھنے والی دوستانہ تائیوانی میں بدل دیں گے۔", tip:"ایک پورا جملہ بولیں۔ دوا کا نام اور مقدار واضح بتائیں۔", forElder:"بزرگ کو سنانے کے لیے", done:"ہو گیا", play:"آہستہ اور اونچی آواز میں چلائیں", heard:"میں نے سنا", meaning:"مطلب", voice:"آواز", again:"ایک اور جملہ بولیں", footer:"نگہداشت مواصلات کی مدد ہے، طبی فیصلے کا متبادل نہیں۔ دوا، مقدار اور علامات دوبارہ جانچیں۔", start:"بولنا شروع کریں", stop:"ختم ہونے پر دوبارہ دبائیں", press:"بولنے کے لیے نیچے کا بٹن دبائیں", listening:"سن رہے ہیں…", converting:"سمجھ کر تائیوانی میں بدل رہے ہیں…", failed:"ناکام", human:"انسانی ریکارڈنگ", synth:"تائیوانی آواز ترکیب", note:"نوٹ", ready:"ہو گیا — بزرگ کو سنائیں", recordFail:"ریکارڈ نہیں ہو سکا", playFail:"چل نہیں سکا", lineAccount:"LINE سرکاری اکاؤنٹ" },
  en: { history:'Recent translations', copy:'Copy this sentence', copied:'Copied', tooShort:'Too short — say a full sentence', dirToElder:'I speak to the elder', dirToMe:'The elder speaks to me', forMe:'For me', playMine:'Play translation', eyebrow:'Foreign caregivers × Taiwanese elders', lead:'Speak in your language and we will turn it into friendly Taiwanese that grandparents understand.', tip:'Say one complete sentence. State medicine names and doses clearly.', forElder:'For the elder to hear', done:'Done', play:'Play slow & loud', heard:'I heard', meaning:'Meaning', voice:'Voice', again:'Say another sentence', footer:'A care communication aid, not a substitute for medical judgment. Double-check medicine names, doses, and symptoms.', start:'Start speaking', stop:'Tap again when finished', press:'Tap the button below to speak', listening:'Listening…', converting:'Understanding and converting to Taiwanese…', failed:'Failed', human:'Human recording', synth:'Taiwanese speech synthesis', note:'Note', ready:'Done — play it for the elder', recordFail:'Cannot record', playFail:'Cannot play', lineAccount:'LINE official account' }
};
const LANG_CODES=['zh','id','vi','th','en','tl','my','km','ja','ko','ms','hi','ne','si','bn','ur'];
let lang = localStorage.getItem('maetong-lang') || (navigator.language||'zh').slice(0,2);
if (!LANG_CODES.includes(lang)) lang = 'zh';
const t = key => (I18N[lang]||I18N.en)[key] || I18N.en[key] || I18N.zh[key] || key;
let lastPayload = null;
let direction = localStorage.getItem('maetong-dir') || 'elder';
function applyDir(next){ direction = next==='reverse'?'reverse':'elder'; localStorage.setItem('maetong-dir',direction); document.querySelectorAll('[data-dir]').forEach(el=>el.classList.toggle('active',el.dataset.dir===direction)); }
document.querySelectorAll('[data-dir]').forEach(el=>el.addEventListener('click',()=>applyDir(el.dataset.dir)));
function applyLang(next) {
  lang = LANG_CODES.includes(next) ? next : 'zh';
  localStorage.setItem('maetong-lang', lang);
  document.documentElement.lang = lang;
  document.querySelectorAll('[data-i18n]').forEach(el => { el.textContent = t(el.dataset.i18n); });
  const sel=document.querySelector('#langSelect'); if(sel) sel.value=lang;
  elements.recordLabel.textContent = recorder?.state === 'recording' ? t('stop') : t('start');
  if (!elements.result.hidden && lastPayload) renderResultText(lastPayload);
  else if (recorder?.state !== 'recording') elements.status.textContent = t('press');
  const accountLink = document.querySelector('#lineOfficialAccount');
  if (accountLink.dataset.accountId) accountLink.textContent = `${t('lineAccount')} ${accountLink.dataset.accountId}`;
}
document.querySelector('#langSelect')?.addEventListener('change', e => applyLang(e.target.value));

let recorder;
let chunks = [];
let appConfig = { playbackRate: 0.82, volumeGainDb: 4 };
let audioContext;
let audioSourceNode;
let gainNode;

async function initialize() {
  appConfig = await fetch(new URL('api/config', appBase)).then(r => r.json()).catch(() => appConfig);
  if (appConfig.lineOfficialAccountId) {
    const accountId = appConfig.lineOfficialAccountId.startsWith('@') ? appConfig.lineOfficialAccountId : `@${appConfig.lineOfficialAccountId}`;
    const accountLink = document.querySelector('#lineOfficialAccount');
    accountLink.dataset.accountId = accountId;
    accountLink.textContent = `${t('lineAccount')} ${accountId}`;
    accountLink.href = `https://line.me/R/ti/p/${encodeURIComponent(accountId)}`;
    const institutionLink = document.querySelector('#institutionContact');
    if (institutionLink) institutionLink.href = accountLink.href;
  }
  if (appConfig.liffId && window.liff) {
    await window.liff.init({ liffId: appConfig.liffId }).catch(console.warn); try{ const p=await window.liff.getProfile(); window.__maetongUserId=p.userId; window.__maetongAccessToken=window.liff.getAccessToken(); }catch{} refreshPlan();
try{ const q=new URLSearchParams(location.search); let code=q.get('code'); const st=q.get('liff.state'); if(!code&&st){ code=new URLSearchParams(st.startsWith('?')?st.slice(1):st).get('code'); } if(code && localStorage.getItem('maetong-redeemed')!==code){ localStorage.setItem('maetong-redeemed',code); document.querySelector('#inviteCode').value=code; setTimeout(()=>document.querySelector('#redeemButton')?.click(),800); } }catch{}
  }
}

function setRecording(active) {
  elements.recordButton.classList.toggle('recording', active);
  elements.recordButton.setAttribute('aria-pressed', String(active));
  elements.recordLabel.textContent = active ? t('stop') : t('start');
  elements.status.textContent = active ? t('listening') : t('press');
}

async function startRecording() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const preferredType = ['audio/webm;codecs=opus', 'audio/mp4'].find(MediaRecorder.isTypeSupported) || '';
  recorder = new MediaRecorder(stream, preferredType ? { mimeType: preferredType } : undefined);
  chunks = [];
  recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
  recorder.onstop = () => {
    stream.getTracks().forEach(track => track.stop());
    uploadRecording(new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }));
  };
  recorder.start(200);
  setRecording(true);
}

function stopRecording() {
  if (recorder?.state === 'recording') recorder.stop();
  setRecording(false);
  elements.status.textContent = t('converting');
  elements.recordButton.disabled = true;
}

async function uploadRecording(blob) {
  try {
    const form = new FormData();
    if (blob.size < 2000) throw new Error(t('tooShort'));
    const ext = /mp4|m4a|aac/.test(blob.type) ? 'm4a' : 'webm';
    form.append('audio', blob, `speech.${ext}`);
    form.append('direction', direction);
    form.append('lang', lang);
    const response = await fetch(new URL('api/convert', appBase), { method: 'POST', body: form, headers: authHeaders() });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || t('failed'));
    showResult(payload);
  } catch (error) {
    elements.status.textContent = `${t('failed')}：${error.message}`;
  } finally {
    elements.recordButton.disabled = false;
  }
}

function renderResultText(payload) {
  const reverse = payload.direction === 'reverse';
  document.querySelector('#resultEyebrow').textContent = reverse ? t('forMe') : t('forElder');
  elements.playButton.textContent = reverse ? t('playMine') : t('play');
  document.querySelector('#sourceRow').hidden = reverse;
  elements.taigiText.textContent = reverse ? payload.translatedText : payload.taigiText;
  elements.transcript.textContent = payload.transcript;
  elements.backTranslation.textContent = reverse ? payload.mandarinMeaning : payload.mandarinBackTranslation;
  elements.audioSource.textContent = payload.source === 'human' ? t('human') : t('synth');
  elements.safetyNote.textContent = payload.safetyNote ? `${t('note')}：${payload.safetyNote}` : '';
  elements.safetyNote.hidden = !payload.safetyNote;
}
function saveHistory(payload){ try{ const main=payload.direction==='reverse'?payload.translatedText:payload.taigiText; const meaning=payload.direction==='reverse'?payload.mandarinMeaning:payload.mandarinBackTranslation; const list=JSON.parse(localStorage.getItem('maetong-history')||'[]'); list.unshift({main,meaning,heard:payload.transcript,at:Date.now()}); localStorage.setItem('maetong-history',JSON.stringify(list.slice(0,20))); renderHistory(); }catch{} }
function renderHistory(){ try{ const list=JSON.parse(localStorage.getItem('maetong-history')||'[]'); elements.history.hidden=!list.length; elements.historyList.innerHTML=''; list.forEach(item=>{ const d=document.createElement('div'); d.style.cssText='padding:10px 0;border-bottom:1px solid #ddd'; const b=document.createElement('strong'); b.textContent=item.main||''; const p=document.createElement('div'); p.textContent=(item.heard||'')+(item.meaning?' ／ '+item.meaning:''); d.append(b,p); elements.historyList.append(d); }); }catch{} }
function showResult(payload) { saveHistory(payload);
  lastPayload = payload;
  renderResultText(payload);
  elements.audio.pause();
  if (payload.direction === 'reverse') { speakTranslation(payload); }
  else elements.audio.src = payload.audioUrl;
  elements.audio.playbackRate = Number(payload.playbackRate || appConfig.playbackRate || 0.82);
  elements.audio.preservesPitch = true;
  elements.result.hidden = false;
  elements.result.scrollIntoView({ behavior: 'smooth', block: 'start' });
  elements.status.textContent = t('ready');
}

function speakTranslation(payload) {
  try {
    speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(payload.translatedText);
    utter.lang = { zh:'zh-TW', id:'id-ID', vi:'vi-VN', th:'th-TH', en:'en-US', tl:'fil-PH', my:'my-MM', km:'km-KH', ja:'ja-JP', ko:'ko-KR', ms:'ms-MY', hi:'hi-IN', ne:'ne-NP', si:'si-LK', bn:'bn-BD', ur:'ur-PK' }[payload.targetLang] || 'en-US';
    utter.rate = 0.9;
    speechSynthesis.speak(utter);
  } catch {}
}
let playing = false;

async function playLouder() {
  // Guard against overlapping playback (double tap / re-entry), which sounds
  // like an echo of the same sentence.
  if (playing) return;
  playing = true;
  elements.playButton.disabled = true;
  try {
    if (!audioContext) {
      audioContext = new AudioContext();
      audioSourceNode = audioContext.createMediaElementSource(elements.audio);
      gainNode = audioContext.createGain();
      gainNode.gain.value = Math.pow(10, Number(appConfig.volumeGainDb || 4) / 20);
      audioSourceNode.connect(gainNode).connect(audioContext.destination);
    }
    await audioContext.resume();
    elements.audio.pause();
    elements.audio.currentTime = 0;
    await elements.audio.play();
    await new Promise(resolve => {
      elements.audio.onended = resolve;
      elements.audio.onerror = resolve;
    });
  } finally {
    playing = false;
    elements.playButton.disabled = false;
  }
}

elements.recordButton.addEventListener('click', async () => {
  try { recorder?.state === 'recording' ? stopRecording() : await startRecording(); }
  catch (error) { elements.status.textContent = `${t('recordFail')}：${error.message}`; }
});
elements.playButton.addEventListener('click', () => { if (lastPayload?.direction === 'reverse') { speakTranslation(lastPayload); return; } playLouder().catch(error => { elements.status.textContent = `${t('playFail')}：${error.message}`; }); });
elements.copyButton.addEventListener('click', async () => { const text=document.querySelector('#taigiText')?.textContent||''; try{ await navigator.clipboard.writeText(text); elements.copyButton.textContent=t('copied'); setTimeout(()=>elements.copyButton.textContent=t('copy'),1500);}catch{} });
renderHistory();
elements.againButton.addEventListener('click', () => { elements.result.hidden = true; elements.status.textContent = t('press'); elements.recordButton.focus(); });

applyDir(direction);
applyLang(lang);
initialize();

function authHeaders(extra={}){ return window.__maetongAccessToken ? {...extra, authorization:'Bearer '+window.__maetongAccessToken} : extra; }
async function refreshPlan(){ try{ const r=await fetch('api/plan',{headers:authHeaders()}); const p=await r.json(); if(!r.ok){ document.querySelector('#planStatus').textContent='請在 LINE 裡開啟台語嘛耶通'; return; } window.__maetongRole=p.role; applyRoleVisibility(p.role); document.querySelector('#planStatus').textContent=({family:'家庭版',plus:'家庭 Plus',trial:'試用中',free:'試用已結束'}[p.plan]||'試用已結束')+`｜已用 ${p.used}/${p.quota} 句`+(p.autoRenew?'｜自動續訂中':''); }catch{ document.querySelector('#planStatus').textContent='請在 LINE 裡開啟台語嘛耶通'; } }
document.querySelector('#redeemButton')?.addEventListener('click', async()=>{ const code=document.querySelector('#inviteCode').value; const r=await fetch('api/redeem',{method:'POST',headers:authHeaders({'content-type':'application/json'}),body:JSON.stringify({code})}); const p=await r.json(); alert(p.ok?'綁定成功，已升級家庭版':(p.error||'綁定失敗')); refreshPlan(); });
refreshPlan();

document.querySelector('#inviteQrButton')?.addEventListener('click', async()=>{ const r=await fetch('api/invite',{method:'POST',headers:authHeaders({'Content-Type':'application/json'}),body:'{}'}); const d=await r.json(); const box=document.querySelector('#inviteQr'); if(!d.ok){ alert(d.error||'產生失敗'); return; } const link='https://liff.line.me/2013147366-YwkmSHsv?code='+d.code; box.innerHTML='<p>請看護用 LINE 掃描，自動綁定家庭方案（7 天內有效）</p><div id="inviteQrImg" style="width:260px;height:260px;margin:0 auto"></div><p>'+d.code+'</p>'; if(window.QRCode){ new QRCode(document.querySelector('#inviteQrImg'),{text:link,width:260,height:260}); } else { document.querySelector('#inviteQrImg').textContent=link; } });

async function refreshMembers(){ const box=document.querySelector('#memberList'); if(!box||!window.__maetongUserId) return; const r=await fetch('api/members',{headers:authHeaders()}); const d=await r.json(); if(!d.members?.length){ box.innerHTML=''; return; } box.innerHTML=d.members.map(m=>'<p>已綁定看護：'+m.id+'</p><button class="secondary-button" data-unbind="'+m.memberId+'">解除綁定</button>').join(''); box.querySelectorAll('[data-unbind]').forEach(b=>b.addEventListener('click',async()=>{ if(!confirm('確定解除這位看護的家庭方案？')) return; await fetch('api/unbind',{method:'POST',headers:authHeaders({'Content-Type':'application/json'}),body:JSON.stringify({memberId:b.dataset.unbind})}); alert('已解除綁定'); refreshMembers(); })); }
setInterval(()=>{ if(!document.hidden) refreshMembers(); },30000); refreshMembers();

setInterval(()=>{ if(!document.hidden && window.__maetongUserId) refreshPlan(); },30000);

function applyRoleVisibility(role){ const hide = role==='caregiver' || (typeof lang!=='undefined' && lang!=='zh'); const sec=document.querySelector('#familySection'); if(sec) sec.style.display=hide?'none':''; const badge=document.querySelector('#caregiverBadge'); if(badge){ badge.hidden=!hide; badge.textContent=hide?('看護編號：'+String(window.__maetongUserId||'').slice(0,8)):''; } }
// 角色顯示由 refreshPlan 更新，不再每秒輪詢。

async function subscribe(tier){
  const payerEmail=document.querySelector('#payerEmail').value.trim();
  const carrier=document.querySelector('#invoiceCarrier').value.trim();
  const buyer={
    email:payerEmail,
    carrierType:carrier?'0':'',
    carrierNum:carrier,
    loveCode:document.querySelector('#invoiceLoveCode').value.trim(),
    ubn:document.querySelector('#invoiceUbn').value.trim()
  };
  const r=await fetch('api/subscribe',{method:'POST',headers:authHeaders({'content-type':'application/json'}),body:JSON.stringify({tier,payerEmail,buyer})});
  const d=await r.json();
  if(!d.ok){ alert(d.error||'建立訂閱失敗'); return; }
  const form=document.createElement('form');
  form.method=d.form.method; form.action=d.form.action;
  for(const [name,value] of Object.entries(d.form.fields)){
    const input=document.createElement('input');
    input.type='hidden'; input.name=name; input.value=value; form.appendChild(input);
  }
  document.body.appendChild(form); form.submit();
}
document.querySelector('#subscribeFamily')?.addEventListener('click',()=>subscribe('family'));
document.querySelector('#subscribePlus')?.addEventListener('click',()=>subscribe('plus'));
document.querySelector('#cancelSubscription')?.addEventListener('click',async()=>{
  if(!confirm('確定取消自動續訂？已付費期間仍可使用到到期日。')) return;
  const r=await fetch('api/subscription/cancel',{method:'POST',headers:authHeaders({'content-type':'application/json'}),body:'{}'});
  const d=await r.json();
  alert(d.ok?'已取消自動續訂':(d.error||'取消失敗'));
  refreshPlan();
});

document.querySelector('#inquirySubmit')?.addEventListener('click', async event => {
  const button = event.currentTarget;
  const result = document.querySelector('#inquiryMessageResult');
  const value = id => document.querySelector(id).value.trim();
  const households = value('#inquiryHouseholds');
  button.disabled = true;
  result.textContent = '送出中…';
  try {
    const r = await fetch('api/institution-inquiry', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        company: value('#inquiryCompany'),
        ubn: value('#inquiryUbn'),
        contact: value('#inquiryContact'),
        phone: value('#inquiryPhone'),
        email: value('#inquiryEmail'),
        households: households === '' ? undefined : Number(households),
        message: value('#inquiryMessage')
      })
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) throw new Error(d.error || '送出失敗，請稍後再試');
    result.textContent = '已收到，我們會盡快聯繫您';
    ['#inquiryCompany', '#inquiryUbn', '#inquiryContact', '#inquiryPhone',
     '#inquiryEmail', '#inquiryHouseholds', '#inquiryMessage']
      .forEach(id => { document.querySelector(id).value = ''; });
  } catch (error) {
    result.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

// --- 伺服器翻譯紀錄與 Plus 常用句收藏 -----------------------------------
// 最近翻譯優先讀伺服器（依方案保留期），失敗 fallback 本機紀錄。
async function refreshServerHistory() {
  if (!window.__maetongAccessToken) return;
  try {
    const r = await fetch('api/history', { headers: authHeaders() });
    const d = await r.json();
    if (!r.ok || !Array.isArray(d.history) || !d.history.length) return;
    elements.history.hidden = false;
    elements.historyList.innerHTML = '';
    d.history.slice(0, 20).forEach(item => {
      const div = document.createElement('div');
      div.style.cssText = 'padding:10px 0;border-bottom:1px solid #ddd';
      const b = document.createElement('strong');
      b.textContent = item.translatedText || '';
      const p = document.createElement('div');
      p.textContent = item.sourceText || '';
      div.append(b, p);
      elements.historyList.append(div);
    });
  } catch { /* fallback 本機紀錄 */ }
}
async function refreshFavorites() {
  if (!window.__maetongAccessToken) return;
  try {
    const r = await fetch('api/favorites', { headers: authHeaders() });
    const d = await r.json();
    const section = document.querySelector('#favorites');
    const list = document.querySelector('#favoriteList');
    if (!r.ok || !d.ok || !d.favorites?.length) { if (section) section.hidden = true; return; }
    section.hidden = false;
    list.innerHTML = '';
    d.favorites.forEach(fav => {
      const div = document.createElement('div');
      div.style.cssText = 'padding:10px 0;border-bottom:1px solid #ddd';
      const b = document.createElement('strong');
      b.textContent = fav.translatedText;
      const play = document.createElement('button');
      play.className = 'secondary-button';
      play.type = 'button';
      play.textContent = '播放（不扣句數）';
      // 直接播收藏音檔，不走翻譯、不扣額度；無音檔用瀏覽器語音。
      play.addEventListener('click', () => {
        if (fav.audioUrl) {
          elements.audio.src = new URL(fav.audioUrl.replace(/^\//, ''), appBase).href;
          elements.audio.playbackRate = Number(appConfig.playbackRate || 0.82);
          playLouder().catch(() => elements.audio.play().catch(() => {}));
        } else {
          speakTranslation({ translatedText: fav.translatedText, targetLang: fav.lang || 'id' });
        }
      });
      const del = document.createElement('button');
      del.className = 'secondary-button';
      del.type = 'button';
      del.textContent = '刪除收藏';
      del.addEventListener('click', async () => {
        await fetch('api/favorites', {
          method: 'DELETE', headers: authHeaders({ 'content-type': 'application/json' }),
          body: JSON.stringify({ id: fav.id })
        });
        refreshFavorites();
      });
      div.append(b, play, del);
      list.append(div);
    });
  } catch { /* 非 Plus 或未登入時隱藏 */ }
}
document.querySelector('#favoriteButton')?.addEventListener('click', async () => {
  if (!lastPayload) return;
  const reverse = lastPayload.direction === 'reverse';
  const audioPath = !reverse && lastPayload.audioUrl
    ? new URL(lastPayload.audioUrl).pathname.replace(/^.*\/(media|recordings)\//, '/$1/')
    : null;
  const r = await fetch('api/favorites', {
    method: 'POST', headers: authHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify({
      direction: reverse ? 'reverse' : 'elder',
      lang: reverse ? lastPayload.targetLang : lang,
      sourceText: lastPayload.transcript,
      translatedText: reverse ? lastPayload.translatedText : lastPayload.taigiText,
      audioUrl: audioPath
    })
  });
  const d = await r.json().catch(() => ({}));
  alert(d.ok ? '已收藏，播放不扣句數' : (d.error || '收藏失敗'));
  refreshFavorites();
});
setInterval(() => { if(!document.hidden){ refreshServerHistory(); refreshFavorites(); } }, 60000);
document.addEventListener('visibilitychange', () => { if(!document.hidden){ refreshPlan(); refreshMembers(); refreshServerHistory(); refreshFavorites(); } });
setTimeout(() => { refreshServerHistory(); refreshFavorites(); }, 3000);
