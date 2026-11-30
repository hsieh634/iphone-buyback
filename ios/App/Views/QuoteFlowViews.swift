import SwiftUI
import BuybackKit

// MARK: - 根畫面：載入狀態 + 流程

struct QuoteRootView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        Group {
            switch model.loadState {
            case .idle, .loading:
                ProgressView("載入機型中…")
            case .failed(let message):
                ContentUnavailableCompat(title: "無法載入", message: message, systemImage: "wifi.exclamationmark") {
                    Button("重試") { Task { await model.loadCatalog() } }.buttonStyle(.borderedProminent)
                }
            case .loaded:
                if let quote = model.quote {
                    ResultView(quote: quote)
                } else {
                    FlowContainer()
                }
            }
        }
        .alert("發生錯誤", isPresented: Binding(get: { model.errorMessage != nil }, set: { if !$0 { model.errorMessage = nil } })) {
            Button("好") {}
        } message: { Text(model.errorMessage ?? "") }
    }
}

struct FlowContainer: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        if let flow = model.flow {
            VStack(spacing: 0) {
                if flow.step != .model {
                    ProgressView(value: flow.progress).tint(.accentColor).padding(.horizontal).padding(.top, 4)
                        .accessibilityLabel("估價進度")
                }
                content(flow)
                    .animation(.easeInOut(duration: 0.2), value: flow.step)
            }
            .navigationTitle(title(flow))
            .navigationBarTitleDisplayMode(flow.step == .model ? .large : .inline)
            .toolbar {
                if flow.step != .model {
                    ToolbarItem(placement: .navigationBarLeading) {
                        Button { model.flow?.back() } label: { Label("上一步", systemImage: "chevron.left") }
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func content(_ flow: QuoteFlow) -> some View {
        switch flow.step {
        case .model: ModelPickerView(catalog: flow.catalog)
        case .storage: StoragePickerView(phone: flow.model!)
        case .question: QuestionView(question: flow.currentQuestion!, selected: flow.currentQuestion.flatMap(flow.selectedOption(for:)))
        case .review: ReviewView(flow: flow)
        }
    }

    private func title(_ flow: QuoteFlow) -> String {
        switch flow.step {
        case .model: return "iPhone 回收估價"
        case .storage: return flow.model?.name ?? ""
        case .question(let i): return "機況 \(i + 1)/\(flow.questions.count)"
        case .review: return "確認資料"
        }
    }
}

// MARK: - 選機型

struct ModelPickerView: View {
    @EnvironmentObject var model: AppModel
    let catalog: Catalog
    @State private var search = ""

    var body: some View {
        List {
            if search.isEmpty {
                ForEach(catalog.modelsBySeries, id: \.series) { group in
                    Section(group.series) { ForEach(group.models) { row($0) } }
                }
            } else {
                let results = catalog.searchModels(search)
                if results.isEmpty { Text("找不到「\(search)」").foregroundStyle(.secondary) }
                ForEach(results) { row($0) }
            }
        }
        .searchable(text: $search, prompt: "搜尋機型，例如 15 Pro")
    }

    private func row(_ m: PhoneModel) -> some View {
        Button { model.flow?.selectModel(m) } label: {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(m.name).font(.body.weight(.medium)).foregroundStyle(.primary)
                    Text(m.variants.map(\.storageLabel).joined(separator: " · ")).font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                VStack(alignment: .trailing, spacing: 2) {
                    Text("最高").font(.caption2).foregroundStyle(.secondary)
                    Text(Formatters.price(m.maxPrice)).font(.subheadline.weight(.semibold)).foregroundStyle(.tint)
                }
            }
        }
        .accessibilityHint("選擇此機型")
    }
}

// MARK: - 選容量

struct StoragePickerView: View {
    @EnvironmentObject var model: AppModel
    let phone: PhoneModel

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text("請選擇容量").font(.title3.bold())
                Text("可在「設定 → 一般 → 關於本機」查看").font(.footnote).foregroundStyle(.secondary)
                LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 12) {
                    ForEach(phone.variants) { v in
                        Button { model.flow?.selectVariant(v) } label: {
                            VStack(spacing: 6) {
                                Text(v.storageLabel).font(.title2.bold())
                                Text("最高 \(Formatters.price(v.maxPrice))").font(.footnote).foregroundStyle(.secondary)
                            }
                            .frame(maxWidth: .infinity, minHeight: 90)
                            .background(RoundedRectangle(cornerRadius: 14).fill(Color(.secondarySystemBackground)))
                            .overlay(RoundedRectangle(cornerRadius: 14).stroke(model.flow?.variant == v ? Color.accentColor : .clear, lineWidth: 2))
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .padding()
        }
    }
}

// MARK: - 機況題目

struct QuestionView: View {
    @EnvironmentObject var model: AppModel
    let question: Question
    let selected: QuestionOption?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text(question.title).font(.title3.bold())
                if let help = question.help, !help.isEmpty {
                    Label(help, systemImage: "info.circle").font(.footnote).foregroundStyle(.secondary)
                }
                ForEach(question.options) { opt in
                    Button { model.flow?.answer(opt) } label: {
                        HStack {
                            Text(opt.label).multilineTextAlignment(.leading)
                            Spacer()
                            Image(systemName: selected == opt ? "checkmark.circle.fill" : "circle")
                                .foregroundStyle(selected == opt ? Color.accentColor : .secondary)
                        }
                        .padding()
                        .frame(maxWidth: .infinity, minHeight: 56)
                        .background(RoundedRectangle(cornerRadius: 12).fill(Color(.secondarySystemBackground)))
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(selected == opt ? .isSelected : [])
                }
            }
            .padding()
        }
        .id(question.key) // 換題時重設捲動位置
    }
}

// MARK: - 確認

struct ReviewView: View {
    @EnvironmentObject var model: AppModel
    let flow: QuoteFlow

    var body: some View {
        List {
            Section("手機") {
                LabeledContent("機型", value: flow.model?.name ?? "")
                LabeledContent("容量", value: flow.variant?.storageLabel ?? "")
            }
            Section("機況（點選可修改）") {
                ForEach(flow.questions) { q in
                    Button { model.flow?.edit(questionKey: q.key) } label: {
                        LabeledContent(q.title, value: flow.selectedOption(for: q)?.label ?? "未回答")
                    }
                    .foregroundStyle(.primary)
                }
            }
            Section {
                Button {
                    Task { await model.submitQuote() }
                } label: {
                    HStack { Spacer(); if model.submitting { ProgressView() } else { Text("查看估價").bold() }; Spacer() }
                }
                .disabled(!flow.isComplete || model.submitting)
            }
        }
    }
}

// MARK: - 結果

struct ResultView: View {
    @EnvironmentObject var model: AppModel
    let quote: Quote
    @State private var showLead = false

    var body: some View {
        ScrollView {
            VStack(spacing: 20) {
                VStack(spacing: 8) {
                    Text(quote.title).font(.headline).foregroundStyle(.secondary)
                    if quote.accepted {
                        Text("預估回收價").font(.subheadline)
                        Text(quote.priceRangeText).font(.system(size: 34, weight: .bold, design: .rounded)).minimumScaleFactor(0.6).lineLimit(1)
                            .accessibilityLabel("預估回收價 \(quote.priceRangeText)")
                    } else {
                        Image(systemName: "xmark.octagon.fill").font(.system(size: 44)).foregroundStyle(.red)
                        Text("很抱歉，無法收購").font(.title2.bold())
                        ForEach(quote.reasons, id: \.self) { Text($0).foregroundStyle(.secondary).multilineTextAlignment(.center) }
                    }
                }
                .padding(24).frame(maxWidth: .infinity)
                .background(RoundedRectangle(cornerRadius: 20).fill(Color(.secondarySystemBackground)))

                VStack(alignment: .leading, spacing: 8) {
                    Text("您填寫的機況").font(.headline)
                    ForEach(quote.answers, id: \.question) { a in
                        HStack(alignment: .top) {
                            Text(a.title).foregroundStyle(.secondary)
                            Spacer()
                            Text(a.label).multilineTextAlignment(.trailing).foregroundStyle(a.deducted ? .orange : .primary)
                        }.font(.subheadline)
                    }
                }

                Text(quote.disclaimer).font(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)

                if quote.accepted {
                    Button { showLead = true } label: { Text("預約回收").bold().frame(maxWidth: .infinity, minHeight: 44) }
                        .buttonStyle(.borderedProminent)
                }
                Button("重新估價") { model.startOver() }.buttonStyle(.bordered)
            }
            .padding()
        }
        .navigationTitle("估價結果")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $showLead) { LeadFormView() }
    }
}

// MARK: - 預約表單

struct LeadFormView: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var phone = ""
    @State private var contactTime = "不限"
    @State private var note = ""
    @State private var sending = false
    @State private var error: String?
    @State private var success: String?

    private let times = ["不限", "平日白天", "平日晚上", "假日"]
    private var valid: Bool { Validators.isValidName(name) && Validators.normalizedPhone(phone) != nil }

    var body: some View {
        NavigationStack {
            Form {
                if let success {
                    Section { Label(success, systemImage: "checkmark.circle.fill").foregroundStyle(.green) }
                } else {
                    Section("聯絡資料") {
                        TextField("姓名", text: $name).textContentType(.name)
                        TextField("手機號碼", text: $phone).keyboardType(.phonePad).textContentType(.telephoneNumber)
                        if !phone.isEmpty && Validators.normalizedPhone(phone) == nil {
                            Text("請輸入正確的電話號碼").font(.caption).foregroundStyle(.red)
                        }
                        Picker("方便聯絡時段", selection: $contactTime) { ForEach(times, id: \.self) { Text($0) } }
                        TextField("備註（選填）", text: $note, axis: .vertical).lineLimit(2...4)
                    }
                    if let error { Section { Text(error).foregroundStyle(.red) } }
                    Section {
                        Text("您的資料僅用於本次回收聯繫。").font(.footnote).foregroundStyle(.secondary)
                    }
                }
            }
            .navigationTitle("預約回收")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(success == nil ? "取消" : "完成") { dismiss() } }
                if success == nil {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("送出") { Task { await send() } }.disabled(!valid || sending)
                    }
                }
            }
        }
    }

    private func send() async {
        sending = true; error = nil
        defer { sending = false }
        do {
            success = try await model.submitLead(name: name, phone: Validators.normalizedPhone(phone) ?? phone, contactTime: contactTime, note: note)
        } catch {
            self.error = error.localizedDescription
        }
    }
}

// MARK: - 估價紀錄

struct HistoryView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        List {
            if model.history.isEmpty {
                Text("尚無估價紀錄").foregroundStyle(.secondary)
            }
            ForEach(model.history) { e in
                Button { Task { await model.openHistory(e) } } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(e.title).font(.body.weight(.medium))
                        HStack {
                            Text(e.priceText).foregroundStyle(e.accepted ? Color.accentColor : .red)
                            Spacer()
                            Text(e.date, style: .date).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                }
                .foregroundStyle(.primary)
            }
        }
        .navigationTitle("估價紀錄")
        .toolbar { if !model.history.isEmpty { Button("清除") { model.clearHistory() } } }
    }
}

// iOS 16 沒有 ContentUnavailableView，自製簡易版
struct ContentUnavailableCompat<Actions: View>: View {
    let title: String
    let message: String
    let systemImage: String
    @ViewBuilder let actions: Actions

    var body: some View {
        VStack(spacing: 12) {
            Image(systemName: systemImage).font(.system(size: 44)).foregroundStyle(.secondary)
            Text(title).font(.title3.bold())
            Text(message).foregroundStyle(.secondary).multilineTextAlignment(.center)
            actions
        }
        .padding()
    }
}
