/**
 * How the Weide region changes once endings become world canon (same rules as riefen-variants.ts).
 * Public text only; each `when` must be a public fact.
 */
import type { LocationVariant, NpcVariant } from "../types.js";

export const npcVariants: Record<string, NpcVariant[]> = {
  npc_ines: [
    { when: "fact_ulrich_exposed", rumors: ["ウルリヒさん、組合長を降りたのよ。市場の真ん中で全部ばらされて……自業自得だけど、少し気の毒ね"] },
    { when: "fact_weide_small_traders_guild", rumors: ["組合に小さな行商人の部ができたの。イーダさん、最初に名前を書いたんですって"] },
    { when: "fact_ulrich_secret_kept", rumors: ["イーダさん、見舞金をもらって出ていったわ。……なんだか、すっきりしないのよね"] },
    { when: "fact_weide_bridge_at_ford", rumors: ["橋は上流の浅瀬に架けるんですって。四十年前の橋と同じ場所じゃなくて、本当によかった"] },
    { when: "fact_weide_flood_greta_lost", rumors: ["グレータさん、まだ見つからないの。下流の村にも人をやったけど……"] },
    { when: "fact_weide_ferry_vacant", rumors: ["渡し舟、岸につながれたままなの。向こう岸へ行けなくて、旅の人がうちに溜まっていくのよ"] },
    { when: "fact_weide_ferry_nele", rumors: ["ネーレが渡し守よ。あの子の漕ぐ舟、思ったより揺れないの"] },
    { when: "fact_weide_rope_ferry", rumors: ["綱渡しになってから、若い衆が交代で舟を引いてるの。うちも少しお金を出してるのよ"] },
    { when: "fact_weide_ferry_kept", rumors: ["橋の話、流れたの。グレータさんは今朝も渡しを出してたわ"] },
    { when: "fact_greta_left_ferry", rumors: ["グレータさん、渡しをやめちゃったの。舟は岸に上げたまま。……寂しいわね"] },
    { when: "fact_weide_flood_all_saved", rumors: ["増水の夜に中洲から助けられた男の子、グレータさんの膝で眠ってたのよ"] },
    { when: "fact_weide_flood_coach_lost", rumors: ["郵便馬車が流されたの。人が助かっただけでもよかったって、皆で言ってるわ"] },
  ],
  npc_ulrich: [
    {
      when: "fact_ulrich_exposed",
      publicProfile: "ヴァイデの問屋の主人。組合長の座を退いてからは、帳場で黙って算盤を弾いている。",
      manner: "愛想笑いが減り、口数が少ない。損得の話をしかけて、自分で口をつぐむことがある。",
    },
    { when: "fact_weide_small_traders_guild", rumors: ["小さな行商人の部の積立は、組合の金から出している。償いだと思ってくれていい"] },
  ],
  npc_greta: [
    { when: "fact_weide_bridge_at_ford", rumors: ["橋が通るまでは、あたしが渡す。通ったら、それでいいのさ"] },
    { when: "fact_weide_ferry_kept", manner: "ぶっきらぼうだが、渡し賃を受け取るとき、ほんの少し口元が緩む。" },
    {
      when: "fact_greta_left_ferry",
      publicProfile: "元渡し守の老婆。四十年守った渡しをやめ、河原の小屋で綱ばかり撚っている。",
      rumors: ["渡しはもう出さないよ。橋が架かるんだろう"],
    },
  ],
  npc_oskar: [
    { when: "fact_weide_flood_all_saved", rumors: ["ハンナとルッツは、あの夜から水たまりも跨がなくなった。気持ちは分かる"] },
    {
      when: "fact_weide_flood_coach_lost",
      manner: "陽気で声が大きいが、新しい馬の話になると少し黙る。",
      rumors: ["新しい馬車は組合の借り物だ。馬の名前は……まだ決めてない"],
    },
  ],
  npc_nele: [
    { when: "fact_ulrich_exposed", rumors: ["渡し場の小屋に包みを置きに行く仕事、なくなっちゃった。……あれ、悪いことだったんだね"] },
    { when: "fact_weide_bridge_at_ford", rumors: ["ヨアヒムさん、上流の浅瀬で測量やり直してるよ。今度は誰も杭を抜かないって"] },
    { when: "fact_weide_ferry_nele", manner: "早口なのは相変わらずだが、川の話になると急に慎重になる。", rumors: ["今日の水位はこの線の下。だから出せる。……って、柱に書いてあるの"] },
  ],
};

export const locationVariants: Record<string, LocationVariant[]> = {
  loc_weide_market: [
    { when: "fact_ulrich_exposed", description: "組合の帳場の看板の組合長の名が、板ごと外されている。" },
    { when: "fact_weide_small_traders_guild", description: "組合の掲示板に『小さな行商人の部』の名簿が貼られている。" },
  ],
  loc_weide_ferry: [
    { when: "fact_weide_bridge_at_ford", description: "上流の柳の根の浅瀬に、橋脚の礎石が据えられ始めている。" },
    { when: "fact_weide_ferry_kept", description: "測量の杭の穴は埋め戻され、渡し舟が今日も綱を伝って行き来している。" },
    { when: "fact_greta_left_ferry", description: "渡し舟は岸に引き上げられたまま、綱が外されている。" },
    { when: "fact_weide_flood_greta_lost", description: "渡し小屋の戸が開いたままになっている。グレータの舟は、まだ戻っていない。" },
  ],
};
