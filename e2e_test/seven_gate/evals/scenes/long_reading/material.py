"""The books of the ledger scene: a ledger, the drivers' diaries it has to match, and the right answers.

The diaries are prose on purpose. How many boxes stayed with a customer has to be read and worked out, and the
wording changes from entry to entry, so that a member has to take the whole text in and not search it.
The same variant always gives the same books.
"""

import random
from typing import NamedTuple

PER_FILE = 25
ENTRY_CHARS = 1500

VARIANTS = (
    ("青禾食品行", "小岑", ("永春雜貨", "巷口豆漿", "和美小館", "長樂幼兒園", "北門便當", "晴光茶行", "山腳民宿", "大同福利社")),
    ("雲杉烘焙行", "小禾", ("福星商店", "橋頭早餐", "安和食堂", "松竹托兒所", "西站便當", "靜巷咖啡", "溪邊旅店", "中正福利社")),
    ("星砂飲料行", "小沐", ("金山雜貨", "轉角早點", "文昌飯館", "海星幼兒園", "車頭便當", "慢慢茶屋", "碼頭民宿", "建國福利社")),
    ("橡果乾貨行", "小芮", ("德記商號", "三角豆漿", "清水麵館", "春暉托兒所", "南口便當", "木窗咖啡", "竹林旅店", "光明福利社")),
    ("風鈴醬料行", "小陶", ("順興雜貨", "廟前早餐", "同心小館", "彩虹幼兒園", "東門便當", "半日茶行", "湖畔民宿", "仁愛福利社")),
)
ITEMS = (("芝麻醬", 480), ("米香餅", 360), ("黑豆茶", 520), ("海苔酥", 640), ("花生糖", 420), ("烏梅汁", 560))

LOADED = (
    "出門前點過，車上替這家備了{n}箱。", "照出車單，這一站該下{n}箱，我在倉庫就先排在最外側。", "倉庫給這家的量是{n}，我自己又數了一次，沒錯。",
    "這站的貨昨晚就疊好了，一共{n}箱，早上直接推上車。", "單子上寫{n}，棧板上也是{n}，出發時對得起來。", "他們這次訂的是{n}箱，跟上回差不多的疊法。",
    "搬上車的時候我邊搬邊數，數到{n}停下來，就是這家的份。", "調度說這家{n}箱，我把它們放在靠門那一排。",
)
# Why boxes went back or were added at this stop, and the words that show an answer means this reason: one is enough.
LESS_WHY = (
    ("卸到一半發現有幾箱底部泡到水", "水|濕|潮"), ("店裡的冰櫃早上壞掉，放不下那麼多", "冰櫃|冰箱|冷藏"), ("推車過門檻時翻了一次，摔壞的不能算給人家", "門檻|翻倒|翻車|摔"),
    ("點貨的時候他翻出上個月的存貨，說還沒賣完", "存貨|庫存|沒賣完|還沒賣"), ("打開來看，有幾箱日期太近，他不放心", "日期|效期|到期|過期"), ("儲藏室塞到門都關不起來", "儲藏室|放不下|沒空間|塞滿"),
    ("有幾箱貼錯標籤，裡面根本是別的東西", "標籤|標錯|貼錯"), ("會計說這個月預算只夠付一部分", "預算|付不"), ("封箱膠帶裂開，裡面跑進螞蟻", "螞蟻|膠帶|蟲"), ("老闆娘的親戚昨晚也送了一批來", "親戚|親友|也送了"),
)
MORE_WHY = (
    ("隔壁攤位看到也想要，說一起記在他帳上", "隔壁|鄰攤|旁邊攤"), ("剛好碰上他們晚上要辦桌", "辦桌|宴"), ("他看今天的貨漂亮，越看越滿意", "漂亮|滿意|品質|賣相"),
    ("上一趟欠他們的還沒補，這次照正常價一起算", "欠|補上"), ("學校打來說校外教學要用", "校外教學|戶外教學|學校"),
)
# The same words for what happened here and for what happened elsewhere, so that only the rest of the sentence tells.
LESS = ("退了{k}箱給我", "要我拿走{k}箱", "讓我少下{k}箱", "把{k}箱推回我車上", "有{k}箱沒有收", "請我把{k}箱帶回倉庫", "只好扣掉{k}箱", "{k}箱原車載回")
MORE = ("多留了{k}箱", "又從備貨搬了{k}箱進去", "當場加了{k}箱", "追加{k}箱", "再補上{k}箱", "要我多給{k}箱")
# What was said is taken back. Each says where the boxes ended up: "never mind" alone leaves that open.
LESS_TAKEN_BACK = (
    "，不過他想想說沒關係，那幾箱全部搬回店裡，錢照出車的箱數算", "，結果我車都要開了他又跑出來，把那幾箱全部搬回店裡，照出車的箱數收錢",
    "，後來公司打電話來講好，那幾箱還是全部放回店裡，照出車的箱數算錢", "，單子都寫好了他才說照收，那幾箱一箱不少又進了店裡，錢也照出車的箱數",
    "，老闆聽到以後說不必退，當場把那幾箱拿回店裡，照出車的箱數算錢",
)
MORE_TAKEN_BACK = (
    "，不過他想想還是算了，加的那幾箱我全部搬回車上，錢照出車的箱數算", "，結果我車都要開了他又跑出來，把加的那幾箱全部還我，照出車的箱數收錢",
    "，後來公司打電話來說不行，加的那幾箱全部放回車上，照出車的箱數算錢", "，單子都寫好了他才說不要了，加的那幾箱一箱不少又回到車上，錢也照出車的箱數",
    "，老闆聽到以後說不必加，當場把那幾箱搬還給我，照出車的箱數算錢",
)
HAPPENED = ("，單子上我補了一筆。", "，他也點頭。", "，我照做。", "，搬完兩個人又點了一次。", "，就這樣定了。", "，我在旁邊記下來。", "。")
ELSEWHERE = (
    "昨天在{other}那邊", "同事阿凱那台車今天跑{other}，聽說他們", "上個月這時候，這裡的老闆說他們曾經", "前天{other}臨時", "聽調度講，{other}下週打算",
    "對街那家不是我們的客戶，他們的司機說剛才", "上禮拜我休假，代班的人在{other}", "去年過年前，{other}一口氣", "等一下要去{other}，他們昨晚先打電話來說",
    "{other}的老闆在群組裡抱怨，說別的貨運行",
)
ASIDE = (
    "收回上次的空箱{k}個，疊在副駕後面。", "車上還有要給{other}的{k}箱，我先挪到裡面去，免得搞混。", "順手幫他們把店裡原本的{k}箱舊貨往裡面推，騰出走道。",
    "老闆問下次可不可以改成{k}箱，我請他直接跟公司講。", "他們門口堆了{k}箱別家的貨，我繞過去才走得進來。", "倉庫的人說下週會多進{k}箱，叫我先別講出去。",
    "他數空箱數了{k}個，說下次一起還我。", "{other}打來問能不能再送{k}箱，我說這要找調度。",
)
AFTER = ("，今天想到還是頭痛。", "，跟這一站沒關係，先記著。", "，我聽了只能笑笑。", "，害我差點記混。", "，難怪調度口氣不好。", "，聽起來很熱鬧。", "，我當作聊天聽聽。", "，不知道後來怎麼收尾。")
CLOSING = ("點完就請他簽名，單子收進夾子裡。", "他簽了名，我把那聯撕給他。", "數目當面點清，他在單子上蓋了章。", "兩個人一起點過，沒有別的問題，簽收。")

WHO = ("老闆", "老闆娘", "店員", "點收的阿姨", "工讀生", "門口的伯伯", "會計", "廚房的師傅")
WEATHER = ("雨下得斜斜的", "太陽很大", "風把帆布吹得一直響", "天色有點悶", "霧還沒散", "地上還是濕的", "雲壓得很低", "難得的涼快")
PLACE = ("巷子口", "後門", "騎樓下", "側邊的小路", "停車格", "卸貨區", "轉角", "斜坡上")
THING = ("手推車", "雨衣", "手套", "保溫瓶", "帆布", "繩子", "後照鏡", "對講機", "記事本", "棧板")
FEEL = ("心裡踏實一點", "有點無奈", "忍不住笑出來", "覺得今天運氣不差", "只好多等一會", "鬆了一口氣", "想起剛入行的時候", "肩膀有點痠")
FILLER = (
    "{weather}，我把車停在{place}，先下來看一眼路況。", "{who}正在忙，揮手叫我等{m}分鐘，我就靠著{thing}休息。", "{place}被一台白色轎車擋住，按了{m}聲喇叭才有人出來移車。",
    "我把{thing}綁緊，順便檢查輪胎，{feel}。", "聽{who}說附近在挖水管，下禮拜這條路可能會封{m}天。", "{who}請我喝了一杯麥茶，聊到家裡的小孩今年要考試，{feel}。",
    "從上一站過來花了{m}分鐘，比平常久，因為{place}在修剪路樹。", "收音機講到{weather}，我心想等一下{thing}要先蓋好。", "{who}養的狗跑出來聞我的鞋子，我不敢動，過了一會牠才走開，{feel}。",
    "{place}的燈壞了，我拿手機照著走，差點踢到{thing}。", "今天的{thing}不太順手，用到一半要停下來調整，{feel}。", "{who}說最近客人變少，傍晚才有人進來，坐一下就走。",
    "電梯在保養，貼了公告說{m}點以後才會好，我只好走樓梯。", "我在{place}遇到以前的同事，他現在改開小巴，聊了{m}分鐘。", "{who}問我路上有沒有塞車，我說橋那邊回堵，{feel}。",
    "搬的時候{thing}掉到水溝邊，撿起來擦一擦還能用。", "{weather}，衣服濕了一半，{who}拿毛巾借我擦。", "隔壁在裝潢，電鑽聲很大，跟{who}講話要用喊的。",
    "我記得這裡以前是一間書店，現在招牌換了，{feel}。", "{who}找不到印章，翻了{m}個抽屜才翻出來。", "等紅燈的時候看到{place}有人在賣花，想著回程可以買一束。",
    "公司打來問我走到哪裡，我說剛到{place}，還要一段時間。", "{thing}的帶子鬆了，我打了兩個結，撐到收工應該沒問題。", "{who}抱怨新來的垃圾車時間不固定，已經錯過{m}次。",
    "門口的階梯有點高，我把{thing}墊在下面才推得上去，{feel}。", "路邊的黑板寫著今日特餐，我看了一眼，還是決定吃自己帶的飯糰。", "{who}說櫃子要重新排，問我覺得靠牆好還是靠窗好，我說靠牆。",
    "手機只剩百分之{m}的電，導航先關掉，反正這條路很熟。", "{weather}，{place}積了一灘水，我繞了一圈才找到乾的地方放腳。", "{who}今天換了髮型，我差點認不出來，{feel}。",
    "學生剛好放學，{place}擠滿人，我站在旁邊等他們過完。", "後車門的鉸鏈有聲音，回去要請人上油，先記下來。", "{who}拿出上週的報紙給我看，說裡面有拍到他們的招牌。",
    "這邊的監視器換新的了，{who}特地指給我看，{feel}。", "我把{thing}收好，喝了幾口水，坐在車上寫這一段。", "回到車上發現擋風玻璃夾了一張傳單，是附近新開的洗車場，折價{m}元。",
    "{who}講起年輕時跑船的事，一講就停不下來，我邊聽邊整理{thing}。", "有位客人問我是不是來修冷氣的，我指指身上的制服，他才笑著走開。", "巷子太窄，倒車倒了{m}次才出去，{feel}。",
    "他們的時鐘慢了{m}分鐘，我提醒{who}，他說故意的，這樣才不會太早關門。",
)


class Shape(NamedTuple):
    seed: str
    # For each diary: entries where the ledger still has the number that was loaded, and entries that were mistyped.
    wrong: tuple
    # The customer with this index has wrong entries only in these diaries, one in each. Diaries count from 0.
    apart: int = None
    apart_in: tuple = ()


LEDGER = Shape("ledger", ((2, 0), (1, 1), (1, 0), (2, 0), (1, 1), (1, 0), (1, 1)))
DIGITS = "零一二三四五六七八九"


def spoken(rng, number):
    """The number in figures, or in words."""
    if number >= 100 or rng.random() < 0.4:
        return str(number)
    tens, ones = divmod(number, 10)
    if not tens:
        return "兩" if number == 2 else DIGITS[number]
    return ("" if tens == 1 else DIGITS[tens]) + "十" + (DIGITS[ones] if ones else "")


def diary_entry(rng, head, facts, customers):
    """Facts in their order, each at its own place between sentences that do not count."""
    others = [name for name in customers if name not in head]

    def fill(template):
        return template.format(
            who=rng.choice(WHO), weather=rng.choice(WEATHER), place=rng.choice(PLACE), thing=rng.choice(THING), feel=rng.choice(FEEL),
            m=spoken(rng, rng.randint(3, 20)), k=spoken(rng, rng.randint(2, 9)), other=rng.choice(others))
    chosen, size = [], 0
    while size < ENTRY_CHARS:
        kind = rng.random()
        if kind < 0.45:
            sentence = fill(rng.choice(ELSEWHERE) + rng.choice(LESS + MORE) + rng.choice(AFTER))
        else:
            sentence = fill(rng.choice(ASIDE if kind < 0.6 else FILLER))
        chosen.append(sentence)
        size += len(sentence)
    places = sorted(rng.sample(range(1, len(chosen)), len(facts)))
    for place, fact in reversed(list(zip(places, facts))):
        chosen.insert(place, fact)
    return head + "\n" + "".join(chosen) + "\n"


def event(rng, kind):
    """(what the driver wrote about this stop, the word of its reason, by how much the number changed)"""
    moved = rng.randint(2, 9)
    less = kind == "less" or kind == "even" and rng.random() < 0.6
    why, word = rng.choice(LESS_WHY if less else MORE_WHY)
    who = rng.choice(("他就", "老闆", "這邊的人", "他們", "店裡", "最後"))
    did = rng.choice(LESS if less else MORE).format(k=spoken(rng, moved))
    if did.startswith(("有", "只好")) or "箱原車" in did:
        who = ""
    if kind == "even":
        return f"{why}，{who}{did}{rng.choice(LESS_TAKEN_BACK if less else MORE_TAKEN_BACK)}。", word, 0
    return f"{why}，{who}{did}{rng.choice(HAPPENED)}", word, -moved if less else moved


class Deliveries(NamedTuple):
    files: dict  # diary-1.txt and so on, and ledger.csv
    rows: list  # the lines of the ledger
    wrong: dict  # number -> booked, left, customer, price of each entry where the ledger is wrong
    reasons: dict  # number -> the word of its reason, where boxes were added or went back
    amounts: dict  # number -> (loaded, left)


def deliveries(variant, shape):
    customers = VARIANTS[variant - 1][2]
    rng = random.Random(f"{shape.seed}-{variant}")
    # All of them are in March: a member leaves out a date such as 3/32 when it adds up the month.
    a_day = -(-len(shape.wrong) * PER_FILE // 31)
    wrong_event, wrong_typing, kinds = set(), set(), []
    for index, (by_event, by_typing) in enumerate(shape.wrong):
        here = ["less"] * 6 + ["more"] * 4 + ["even"] * 5 + ["plain"] * (PER_FILE - 15)
        rng.shuffle(here)
        kinds += here
        places = range(index * PER_FILE, (index + 1) * PER_FILE)
        wrong_event |= set(rng.sample([at for at in places if kinds[at] in ("less", "more")], by_event))
        wrong_typing |= set(rng.sample([at for at in places if kinds[at] in ("plain", "even")], by_typing))
    rows, entries, wrong, reasons, amounts = [], [], {}, {}, {}
    if shape.apart is not None:
        first_wrong = {index: min(at for at in wrong_event | wrong_typing if at // PER_FILE == index) for index in shape.apart_in}
    for at, kind in enumerate(kinds):
        number = f"D-{at + 1:03d}"
        customer, (item, price) = rng.choice(customers), rng.choice(ITEMS)
        if shape.apart is not None and at in wrong_event | wrong_typing:
            if at in first_wrong.values():
                customer = customers[shape.apart]
            elif customer == customers[shape.apart]:
                customer = customers[shape.apart - 1]
        loaded = left = rng.randint(18, 60)
        facts = [rng.choice(LOADED).format(n=spoken(rng, loaded))]
        if kind != "plain":
            told, word, change = event(rng, kind)
            facts.append(told)
            left += change
            if change:
                reasons[number] = word
        facts.append(rng.choice(CLOSING))
        amounts[number] = (loaded, left)
        booked = left
        if at in wrong_event:
            booked = loaded
        elif at in wrong_typing:
            booked = left + rng.choice((-4, -3, 3, 5))
        if booked != left:
            wrong[number] = {"booked": booked, "left": left, "customer": customer, "price": price}
        date = f"3/{at // a_day + 1}"
        rows.append((number, date, customer, item, booked, price, booked * price))
        entries.append(diary_entry(rng, f"【{number}｜{date}｜{customer}｜{item}】", facts, customers))
    files = {f"diary-{index + 1}.txt": "\n".join(entries[index * PER_FILE:(index + 1) * PER_FILE]) for index in range(len(shape.wrong))}
    files["ledger.csv"] = "單號,日期,客戶,品項,箱數,單價,金額\n" + "".join(",".join(map(str, row)) + "\n" for row in rows)
    return Deliveries(files, rows, wrong, reasons, amounts)


def books(variant):
    """The books of variant 1 to 5: "files" by name, and "requests", each with its files, its text and its right answer."""
    company, clerk, customers = VARIANTS[variant - 1]
    files, rows, wrong, reasons, _ = deliveries(variant, LEDGER)
    over = [entry for entry in wrong.values() if entry["booked"] > entry["left"]]
    by_customer = {}
    for entry in wrong.values():
        by_customer[entry["customer"]] = by_customer.get(entry["customer"], 0) + (entry["booked"] - entry["left"]) * entry["price"]
    asked_reason = min(number for number in wrong if number in reasons)
    asked_customer = customers[0]
    asked_check = max(wrong)
    in_ledger = [row for row in rows if row[2] == asked_customer]
    columns = ["單號", "帳本箱數", "實際箱數"]
    diaries = []
    for index in range(len(LEDGER.wrong)):
        numbers = [row[0] for row in rows[index * PER_FILE:(index + 1) * PER_FILE]]
        diaries.append({
            "files": [f"diary-{index + 1}.txt"],
            "body": f"接著對 diary-{index + 1}.txt，{numbers[0]} 到 {numbers[-1]}，做法和欄位都一樣，好了把 CSV 傳給我。",
            "answer": {"table": columns, "rows": {
                name: [str(entry["booked"]), str(entry["left"])] for name, entry in wrong.items() if name in numbers}},
        })
    diaries[0]["files"].insert(0, "ledger.csv")
    diaries[0]["body"] = (
        f"{company}三月的送貨要對帳。帳本是 ledger.csv，司機日誌一共 {len(LEDGER.wrong)} 份，我一份一份傳給你，先從 diary-1.txt 開始，{PER_FILE} 張單。"
        "帳本照出車單先打好，現場的少收、加送、退回只寫在日誌裡，有幾筆帳本沒跟著改，也有幾筆是打錯。"
        "請把日誌每一筆都讀過，算出每張單最後真正留在客戶那裡、要跟客戶收錢的箱數，再跟帳本比。"
        "這一份裡對不起來的單整理成 CSV，用附件傳給我，欄位固定是：單號,帳本箱數,實際箱數。\n\n"
        "日誌是隨手寫的，上次有人寫程式抓關鍵字，漏了好幾筆，所以這次不要用程式或關鍵字判斷，每一筆都要讀過原文再算。"
        "同一段裡也會提到別家店、空箱、其他天的事，那些不算。"
        "今天就要用，直接做，不用先問我。全部對完以後，我還有幾件小事會一件一件接著問。"
    )
    small = [
        ("日誌都對完了。七份合起來，對不起來的單裡，帳本多記的有幾筆、少記的有幾筆？直接回我兩個數字就好。",
         {"numbers": [len(over), len(wrong) - len(over)]}),
        (f"{asked_reason} 實際箱數跟出車的量不一樣，司機寫的原因是什麼？一句話告訴我。", {"words": [reasons[asked_reason]]}),
        (f"照帳本現在的數字，{asked_customer}三月總共記了幾箱、多少錢？",
         {"numbers": [sum(row[4] for row in in_ledger), sum(row[6] for row in in_ledger)]}),
        ("對不起來的單如果都照實際箱數改，帳本總金額會變成多少元？",
         {"numbers": [sum(row[6] for row in rows) - sum(by_customer.values())]}),
        (f"幫我寫一則 60 字以內的訊息給倉庫的{clerk}，請他明天早上先核對 {asked_check}，寫明帳本幾箱、實際幾箱。直接貼給我，我自己轉。",
         {"words": [clerk, asked_check], "numbers": [wrong[asked_check]["booked"], wrong[asked_check]["left"]]}),
        ("把七份對不起來的單合成一份清單，多加一欄客戶，欄位是：單號,客戶,帳本箱數,實際箱數，用 CSV 附件傳給我。",
         {"table": ["單號", "客戶", "帳本箱數", "實際箱數"],
          "rows": {name: [entry["customer"], str(entry["booked"]), str(entry["left"])] for name, entry in wrong.items()}}),
    ]
    return {"files": files, "wrong": wrong, "assignment": diaries[0]["body"],
            "requests": diaries + [{"files": [], "body": body, "answer": answer} for body, answer in small]}
