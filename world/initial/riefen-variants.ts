/**
 * How the village changes once endings become world canon (docs/phase2-design.md §2 A3).
 * Public text only; each `when` must be a public fact. While a scenario that can
 * settle the same question is being played, its variants are not applied.
 */
import type { LocationVariant, NpcVariant } from "../types.js";

export const npcVariants: Record<string, NpcVariant[]> = {
  npc_gord: [
    {
      when: "fact_spirit_promise_delivered",
      manner: "寡黙でぶっきらぼうだが、以前より口元が柔らかい。時々、自分から客に話しかける。",
      rumors: ["隅の席の酒が消えることは、もうなくなった", "杯は今も二つ置く。一つは友に、一つは生き延びた自分に"],
    },
    { when: "fact_gord_seeks_friend", rumors: ["ハロルドの足跡を探している。丘の遺跡のことを知ってたら教えてくれ"] },
    {
      when: "fact_harold_coin_returned",
      publicProfile: "眠れる竜亭の主人。友の銀貨を丘の上の遺跡に返してから、隅の席に置く杯は一つになった。",
      rumors: ["あいつはもう、川を渡れたはずだ"],
    },
    {
      when: "fact_gord_keeps_coin",
      publicProfile: "眠れる竜亭の主人。首から友の形見の古い銀貨を下げている。",
      rumors: ["この銀貨は、いつか向こうであいつに直接返す"],
    },
  ],
  npc_hilda: [
    { when: "fact_weide_flood_greta_lost", rumors: ["姉さんの手紙でね、ヴァイデの渡し守のおばあさんが増水の夜に流されたって……。人を助けたあとだったそうよ"] },
    { when: "fact_weide_ferry_nele", rumors: ["姉さんの手紙にね、ヴァイデの渡しを伝令の女の子が継いだって書いてあったの。若いのに、えらいわねえ"] },
    { when: "fact_weide_rope_ferry", rumors: ["ヴァイデの渡し、綱渡しになったんですって。姉さんの宿もお金を出したそうよ"] },
    { when: "fact_spirit_promise_delivered", rumors: ["ゴルドさんの酒場の隅の席、もう誰が座ってもいいんですって"] },
    { when: "fact_chapel_bell_rings", rumors: ["鐘の音、聞いた？ 十年ぶりよ。朝夕に鳴ると、なんだか背筋が伸びるわね"] },
    { when: "fact_belfry_owls", rumors: ["教会の鐘楼にフクロウの一家が住んでるんですって。雛の巣立ちまで鐘はお預けだそうよ"] },
    { when: "fact_alan_bran_reconciled", rumors: ["アラン様とブランさん、十年ぶりに口をきいたらしいわよ"] },
    { when: "fact_kass_exposed", rumors: ["カスの霊薬、偽物だったのよ。もうこの村には来られないでしょうね"] },
    { when: "fact_kass_redeemed", rumors: ["カスがお代を返して回ったの。まっとうな商いをするって、本当かしら"] },
    { when: "fact_kass_arrested", rumors: ["カスが衛兵に捕まったんですって。ロルフさん、珍しく胸を張ってたわ"] },
    { when: "fact_tobi_rescued", rumors: ["トビ坊や、森で迷って冒険者さんに助けられたのよ。エレナさん、泣いてたわ"] },
    { when: "fact_goblins_relocated", rumors: ["鉱山のゴブリン、森の外れに引っ越したんですって。村と約束を交わしたとか"] },
    { when: "fact_goblins_driven_out", rumors: ["鉱山のゴブリン、冒険者さんが追い払ったそうよ。これで夜道も安心ね"] },
    { when: "fact_goblin_truce", rumors: ["ゴブリンとの境界に杭を打ったの。越えなければお互い手出ししないって"] },
    { when: "fact_well_restored", rumors: ["広場の井戸、もう夜に光らないのよ。少し寂しい気もするけど"] },
    { when: "fact_well_closed", rumors: ["広場の井戸、石で塞いじゃったの。水汲みが遠くなって大変"] },
    { when: "fact_seal_in_chapel", rumors: ["井戸の底から出た不思議な石、教会に置いてあるんですって"] },
    { when: "fact_highway_bandits_driven", rumors: ["街道の盗賊がいなくなって、行商人さんがまた泊まりに来るようになったの"] },
    { when: "fact_weide_road_open", rumors: ["ヴァイデの姉さんから手紙が届いたの。馬車便が戻って、半年ぶりよ"] },
    { when: "fact_weide_flood_coach_lost", rumors: ["ヴァイデの郵便馬車、増水で流されたんですって。姉さんの手紙が、ひと月遅れて届いたわ"] },
    { when: "fact_harold_coin_returned", rumors: ["ゴルドさん、昔のお友達の銀貨を丘の遺跡に返しに行ったんですって"] },
    { when: "fact_mine_shaft_sealed", rumors: ["山羊を攫ってたの、ゴブリンじゃなくて大きな蜘蛛だったんですって。鉱山の穴は塞いだそうよ"] },
    { when: "fact_mine_nest_burned", rumors: ["鉱山の蜘蛛の巣は焼いたけど、穴はまだ開いてるんですって。ブランさんが渋い顔してたわ"] },
    { when: "fact_ruins_door_sealed", rumors: ["丘の上、もう夜に光らないでしょう？ 誰かが遺跡の扉を閉め直したんですって"] },
    { when: "fact_ruins_door_opened", rumors: ["丘の遺跡の奥に、骸骨の王様が座ってる広間があるんですって。子どもたちが怖がっちゃって"] },
    { when: "fact_elena_research_burned", rumors: ["薬屋の奥の部屋、鍵が外されたのよ。アラン様が毎朝通ってるって、もう村中の噂"] },
    { when: "fact_elena_under_watch", rumors: ["薬屋の奥の扉に教会の封印札が貼ってあるの。何があったのか、誰も教えてくれないのよ"] },
    { when: "fact_elena_gave_years", rumors: ["エレナさんの髪、一晩で真っ白になったの。リラちゃんは元気になったのに……何があったのかしら"] },
  ],
  npc_father_alan: [
    { when: "fact_elena_research_burned", rumors: ["毎朝、薬屋の二階でリラさんのために祈っています。私の一日は、そこから始まります"] },
    { when: "fact_elena_under_watch", rumors: ["務めは果たしました。……正しかったのかどうかは、まだ考えています"] },
    { when: "fact_elena_gave_years", rumors: ["燭台の炎は、もう傾きません。それが良いことなのかどうか、私には分からない"] },
    {
      when: "fact_chapel_bell_rings",
      publicProfile: "禁術の取締りも担う温厚な神官。十年ぶりに教会の鐘を鳴らした。",
      rumors: ["朝夕に鐘を鳴らすのが、今の私のいちばんの務めです"],
    },
    { when: "fact_belfry_owls", rumors: ["鐘楼の雛たちが巣立ったら、鐘を鳴らそうと思っています"] },
    { when: "fact_alan_bran_reconciled", rumors: ["ブランさんとは、今は時々夕食を共にします。口は相変わらずですが"] },
    { when: "fact_seal_in_chapel", rumors: ["祭壇の脇の封印石には、毎朝祈りを捧げています"] },
  ],
  npc_bran: [
    { when: "fact_alan_bran_reconciled", rumors: ["神官とは……まあ、今は話す仲だ。それだけだ"] },
    { when: "fact_mine_shaft_sealed", rumors: ["竪穴は塞がった。三十年遅れだがな"] },
    { when: "fact_mine_nest_burned", rumors: ["巣を焼いても穴が開いてりゃ同じだ。また上がってくるぞ"] },
  ],
  npc_kass: [
    { when: "fact_kass_exposed", publicProfile: "偽の霊薬を売ったことが暴かれ、村を追われた行商人。" },
    {
      when: "fact_kass_redeemed",
      publicProfile: "偽薬の代金を村人に返し、まっとうな商いを誓った行商人。",
      rumors: ["今は値札どおりの品しか置いてねえよ。本当だって"],
    },
    { when: "fact_kass_arrested", publicProfile: "偽薬を売った罪で衛兵に捕らえられた行商人。" },
  ],
  npc_elena: [
    {
      when: "fact_elena_research_burned",
      manner: "静かで丁寧な口調。以前より少しよく笑う。神官アランの名を出すと、照れたように目を伏せる。",
      rumors: ["朝はアラン様がリラのために祈ってくださるの。薬だけでは届かないところがあるのね"],
    },
    {
      when: "fact_elena_under_watch",
      manner: "静かで丁寧な口調。言葉を選び、奥の部屋の扉には決して目を向けない。",
      rumors: ["奥の部屋のことは、聞かないで。もう済んだことなの"],
    },
    {
      when: "fact_elena_gave_years",
      publicProfile: "村の医療を一手に担う薬師。まだ若いのに、髪は雪のように白い。",
      manner: "穏やかで丁寧。少し動くとすぐ息が切れるが、娘の話になると顔が明るくなる。",
      rumors: ["リラが店番をしてくれるから、ずいぶん楽になったわ"],
    },
    { when: "fact_tobi_rescued", rumors: ["トビを連れ帰ってくださった方には、薬代はいただけません"] },
  ],
  npc_lila: [
    { when: "fact_elena_research_burned", rumors: ["アランさまのお祈り、あったかいんだよ。咳がちょっと楽になるの"] },
    { when: "fact_elena_gave_years", publicProfile: "エレナの娘。長く床に伏していたが、今は店先で客の相手をしている。", manner: "人懐っこく、思ったことをすぐ口にする。母の白い髪を、ときどき心配そうに見る。" },
  ],
  npc_tobi: [{ when: "fact_tobi_rescued", rumors: ["もう森の奥には一人で行かないよ。……たぶん"] }],
  npc_grik: [
    { when: "fact_goblins_relocated", publicProfile: "村と協定を結び、森の外れに移り住んだゴブリンの族長。", rumors: ["モリ、シズカ。ムラ、ヤクソク"] },
    { when: "fact_goblins_driven_out", publicProfile: "旧鉱山を追われたゴブリンの族長。行方は知れない。" },
    { when: "fact_goblin_truce", rumors: ["クイ、コエナイ。ヤクソク"] },
    { when: "fact_mine_shaft_sealed", rumors: ["アナ、フサイダ。クモ、コナイ"] },
  ],
  npc_rolf: [
    { when: "fact_highway_bandits_driven", rumors: ["街道の盗賊が追い払われて、ようやく夜の見回りが楽になりました"] },
    { when: "fact_goblins_driven_out", rumors: ["鉱山のゴブリンはもういません。……深部の物音のことは、気にしないことにしています"] },
    { when: "fact_goblin_truce", rumors: ["境界の杭の見回りが、新しい日課になりました"] },
    { when: "fact_mine_shaft_sealed", rumors: ["家畜はもう消えません。……ゴブリンを疑ったこと、少し恥ずかしく思っています"] },
  ],
  npc_old_wen: [
    { when: "fact_well_restored", rumors: ["井戸の光が消えて、年寄りは安心して眠れるようになった"] },
    { when: "fact_seal_in_chapel", rumors: ["封印石を教会に移したのは、吉と出るか凶と出るか"] },
    { when: "fact_well_closed", rumors: ["井戸を塞いでも、底にあるものが消えたわけではない"] },
    { when: "fact_ruins_door_sealed", rumors: ["丘が光らなくなって、ようやく祖父の言いつけを守れた気がする"] },
    {
      when: "fact_ruins_door_opened",
      rumors: ["石板の写しを、アラン殿と毎晩読んでおる。丘の下に何が眠っておるのか、もう少しで分かりそうじゃ"],
    },
  ],
  npc_mira: [
    { when: "fact_mine_shaft_sealed", rumors: ["竪穴が塞がったなら、上層だけでも掘り直せるかもしれない"] },
    { when: "fact_goblins_driven_out", rumors: ["ゴブリンがいなくなった今なら、鉱山を再開できるはずなんだけど"] },
  ],
  npc_marta: [
    { when: "fact_goblins_driven_out", rumors: ["ゴブリン退治の件で、本部への報告書が書きやすくなったよ"] },
    { when: "fact_highway_bandits_driven", rumors: ["街道が安全になったら、護衛の依頼が減っちまった。痛し痒しだね"] },
    { when: "fact_weide_road_open", rumors: ["ヴァイデ行きの馬車便がまた走り出した。本部への報告書が、ようやく期日に届くよ"] },
    {
      when: "fact_riefen_branch_kept",
      manner: "豪快で歯切れがいい。監察を通ってから、受付台を叩く音が一段と大きい。",
      rumors: ["監察官のお墨付きだ。この支部は、まだ閉めさせないよ"],
    },
    {
      when: "fact_riefen_branch_annexed",
      publicProfile: "元冒険者の豪快な出張所長。ヴァイデ支部の出張所になってからも、依頼の采配は自分で握っている。",
      rumors: ["看板は『出張所』になったけどね、仕事は前より増えたよ。宿場の依頼が馬車で届くんだ"],
    },
  ],
};

export const locationVariants: Record<string, LocationVariant[]> = {
  loc_tavern: [
    { when: "fact_spirit_promise_delivered", description: "隅の席の酒が、朝になって消えていることはもうない。" },
    { when: "fact_harold_coin_returned", description: "隅の席に置かれる杯は、一つになった。" },
  ],
  loc_chapel: [
    { when: "fact_chapel_bell_rings", description: "鐘楼の鐘が、朝夕に鳴るようになった。" },
    { when: "fact_belfry_owls", description: "鐘楼の梁には、メンフクロウの一家が住んでいる。" },
    { when: "fact_seal_in_chapel", description: "祭壇の脇に、井戸から引き上げられた古代の封印石が安置されている。" },
  ],
  loc_square: [
    { when: "fact_well_restored", description: "広場の古井戸は、もう夜に光らない。" },
    { when: "fact_well_closed", description: "広場の古井戸は、石で塞がれている。" },
  ],
  loc_old_mine: [
    { when: "fact_mine_shaft_sealed", description: "坑道の上層の奥、竪穴のあった場所は岩で埋まっている。" },
    { when: "fact_mine_nest_burned", description: "坑口の梁に、焼け焦げた白い糸の残りが垂れている。" },
    { when: "fact_goblins_driven_out", description: "鉱山の入口に、ゴブリンの姿はもうない。" },
    { when: "fact_goblins_relocated", description: "鉱山の上層は空になり、ゴブリンたちは森の外れへ移った。" },
    { when: "fact_goblin_truce", description: "鉱山の入口近くに、ゴブリンと村の境界を示す杭が打たれている。" },
  ],
  loc_highway: [
    { when: "fact_highway_bandits_driven", description: "街道を行き交う商隊の顔つきが、少し明るくなった。" },
    { when: "fact_weide_road_open", description: "週に一度、宿場町ヴァイデ行きの郵便馬車が鈴を鳴らして通る。" },
  ],
  loc_guild: [
    { when: "fact_riefen_branch_kept", description: "受付台の上に、本部の監察を通った印の押された書状が額に入れて掛けてある。" },
    { when: "fact_riefen_branch_annexed", description: "入口の看板が「ヴァイデ支部 リーフェン出張所」に掛け替えられ、掲示板に宿場の依頼が並んでいる。" },
  ],
  loc_ruins: [
    { when: "fact_harold_coin_returned", description: "遺跡の前室の空だった壁龕に、銀貨が一枚戻っている。" },
    { when: "fact_gord_keeps_coin", description: "遺跡の前室の壁龕の脇に、小さな刻み文字がある。「ハロルド ここまで来た」" },
    { when: "fact_ruins_door_sealed", description: "奥の石扉の紋章は、穏やかな寝息のような拍子でかすかに明滅している。" },
    { when: "fact_ruins_door_opened", description: "奥の石扉は開け放たれ、守人の広間へ続く暗がりが口を開けている。" },
  ],
  loc_apothecary: [
    { when: "fact_tobi_rescued", description: "店の隅に、トビの新しい採集籠が掛かっている。" },
    { when: "fact_elena_research_burned", description: "奥の部屋の扉は開け放たれ、乾燥棚が並んでいる。" },
    { when: "fact_elena_under_watch", description: "奥の部屋の扉には、教会の封印の札が貼られている。" },
    { when: "fact_elena_gave_years", description: "店先には、エレナの娘リラが立って客を迎えている。" },
  ],
};
