import Foundation
import onnxruntime

// A small Swift layer over ONNX Runtime's C API: one environment, sessions from files, CPU tensors in and out.

struct ORTError: Error, CustomStringConvertible {
    let description: String
}

nonisolated(unsafe) private let api: UnsafePointer<OrtApi> = {
    guard let base = OrtGetApiBase(), let a = base.pointee.GetApi(UInt32(ORT_API_VERSION)) else {
        fatalError("ONNX Runtime: API version \(ORT_API_VERSION) not available")
    }
    return a
}()

@inline(__always)
private func check(_ status: OpaquePointer?) throws {
    guard let status else { return }
    let message = api.pointee.GetErrorMessage(status).map { String(cString: $0) } ?? "unknown error"
    api.pointee.ReleaseStatus(status)
    throw ORTError(description: message)
}

final class ORTEnvironment: @unchecked Sendable {
    static let shared = try! ORTEnvironment()
    let env: OpaquePointer

    private init() throws {
        var env: OpaquePointer?
        try check(api.pointee.CreateEnv(ORT_LOGGING_LEVEL_ERROR, "ApptorTTS", &env))
        self.env = env!
    }
}

/// An input tensor: int64 or float32, owned until the run is over.
enum ORTInput {
    case int64([Int64], [Int64])
    case float(ArraySlice<Float>, [Int64])
    /// a tensor made once and passed to many runs
    case tensor(ORTTensor)

    static func scalar(_ v: Float) -> ORTInput { .float([v][...], [1]) }
}

/// A float32 output: values and shape.
struct ORTOutput {
    let values: [Float]
    let shape: [Int64]
}

final class ORTSession: @unchecked Sendable {
    private let session: OpaquePointer
    private let memory: OpaquePointer
    let inputNames: [String]
    let outputNames: [String]

    /// threads: intra-op threads (0: ONNX Runtime's default, one per performance core).
    init(path: URL, threads: Int = 0, arena: Bool = false) throws {
        let env = ORTEnvironment.shared.env
        var options: OpaquePointer?
        try check(api.pointee.CreateSessionOptions(&options))
        defer { api.pointee.ReleaseSessionOptions(options) }
        try check(api.pointee.SetIntraOpNumThreads(options, Int32(threads)))
        try check(api.pointee.SetInterOpNumThreads(options, 1))
        try check(api.pointee.SetSessionGraphOptimizationLevel(options, ORT_ENABLE_ALL))
        if !arena { try check(api.pointee.DisableCpuMemArena(options)) }
        var session: OpaquePointer?
        try path.path.withCString { try check(api.pointee.CreateSession(env, $0, options, &session)) }
        self.session = session!
        var memory: OpaquePointer?
        try check(api.pointee.CreateCpuMemoryInfo(OrtDeviceAllocator, OrtMemTypeDefault, &memory))
        self.memory = memory!

        var allocator: UnsafeMutablePointer<OrtAllocator>?
        try check(api.pointee.GetAllocatorWithDefaultOptions(&allocator))
        var count = 0
        try check(api.pointee.SessionGetInputCount(self.session, &count))
        var names: [String] = []
        for i in 0..<count {
            var name: UnsafeMutablePointer<CChar>?
            try check(api.pointee.SessionGetInputName(self.session, i, allocator, &name))
            names.append(String(cString: name!))
            _ = api.pointee.AllocatorFree(allocator, name)
        }
        inputNames = names
        try check(api.pointee.SessionGetOutputCount(self.session, &count))
        names = []
        for i in 0..<count {
            var name: UnsafeMutablePointer<CChar>?
            try check(api.pointee.SessionGetOutputName(self.session, i, allocator, &name))
            names.append(String(cString: name!))
            _ = api.pointee.AllocatorFree(allocator, name)
        }
        outputNames = names
    }

    deinit {
        api.pointee.ReleaseSession(session)
        api.pointee.ReleaseMemoryInfo(memory)
    }

    /// Runs the model and returns the named float outputs. `control` can stop a run from another thread.
    func run(_ inputs: [(String, ORTInput)], outputs: [String], control: RunControl? = nil) throws -> [ORTOutput] {
        var values: [OpaquePointer?] = []
        var buffers: [UnsafeMutableRawPointer] = []
        var inputs_kept: [ORTTensor] = []
        defer {
            let kept = Set(inputs_kept.map { $0.value })
            for v in values where !kept.contains(v!) { api.pointee.ReleaseValue(v) }
            for b in buffers { b.deallocate() }
        }
        for (_, input) in inputs {
            var value: OpaquePointer?
            switch input {
            case let .int64(data, shape):
                let bytes = data.count * 8
                let buf = UnsafeMutableRawPointer.allocate(byteCount: max(bytes, 8), alignment: 16)
                buffers.append(buf)
                data.withUnsafeBytes { buf.copyMemory(from: $0.baseAddress!, byteCount: bytes) }
                try shape.withUnsafeBufferPointer { s in
                    try check(api.pointee.CreateTensorWithDataAsOrtValue(memory, buf, bytes, s.baseAddress, shape.count,
                                                                          ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64, &value))
                }
            case let .float(data, shape):
                let bytes = data.count * 4
                let buf = UnsafeMutableRawPointer.allocate(byteCount: max(bytes, 4), alignment: 16)
                buffers.append(buf)
                data.withUnsafeBytes { buf.copyMemory(from: $0.baseAddress!, byteCount: bytes) }
                try shape.withUnsafeBufferPointer { s in
                    try check(api.pointee.CreateTensorWithDataAsOrtValue(memory, buf, bytes, s.baseAddress, shape.count,
                                                                          ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &value))
                }
            case let .tensor(t):
                inputs_kept.append(t)
                values.append(t.value)
                continue
            }
            values.append(value)
        }
        var results = [OpaquePointer?](repeating: nil, count: outputs.count)
        defer { for r in results { api.pointee.ReleaseValue(r) } }
        let inNames = inputs.map { strdup($0.0) }
        let outNames = outputs.map { strdup($0) }
        defer { (inNames + outNames).forEach { free($0) } }
        var inPtrs = inNames.map { UnsafePointer($0) }
        var outPtrs = outNames.map { UnsafePointer($0) }
        try inPtrs.withUnsafeMutableBufferPointer { ip in
            try outPtrs.withUnsafeMutableBufferPointer { op in
                try values.withUnsafeMutableBufferPointer { iv in
                    try results.withUnsafeMutableBufferPointer { rv in
                        try check(api.pointee.Run(session, control?.options, ip.baseAddress, iv.baseAddress, inputs.count,
                                                  op.baseAddress, outputs.count, rv.baseAddress))
                    }
                }
            }
        }
        return try results.map { value in
            var info: OpaquePointer?
            try check(api.pointee.GetTensorTypeAndShape(value, &info))
            defer { api.pointee.ReleaseTensorTypeAndShapeInfo(info) }
            var dims = 0
            try check(api.pointee.GetDimensionsCount(info, &dims))
            var shape = [Int64](repeating: 0, count: dims)
            try check(api.pointee.GetDimensions(info, &shape, dims))
            var type = ONNX_TENSOR_ELEMENT_DATA_TYPE_UNDEFINED
            try check(api.pointee.GetTensorElementType(info, &type))
            var count = 0
            try check(api.pointee.GetTensorShapeElementCount(info, &count))
            var raw: UnsafeMutableRawPointer?
            try check(api.pointee.GetTensorMutableData(value, &raw))
            guard type == ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT else { return ORTOutput(values: [], shape: shape) }
            let floats = raw!.bindMemory(to: Float.self, capacity: count)
            return ORTOutput(values: Array(UnsafeBufferPointer(start: floats, count: count)), shape: shape)
        }
    }
}

/// Run options whose terminate flag stops a running model (cancellation).
final class RunControl: @unchecked Sendable {
    let options: OpaquePointer

    init() {
        var o: OpaquePointer?
        try! check(api.pointee.CreateRunOptions(&o))
        options = o!
    }

    func terminate() { _ = try? check(api.pointee.RunOptionsSetTerminate(options)) }

    deinit { api.pointee.ReleaseRunOptions(options) }
}

/// A float32 tensor that lives as long as this object (the Vocos STFT kernels).
final class ORTTensor: @unchecked Sendable {
    let value: OpaquePointer
    private let buffer: UnsafeMutableRawPointer
    private let memory: OpaquePointer

    init(_ data: [Float], shape: [Int64]) throws {
        let bytes = data.count * 4
        let buffer = UnsafeMutableRawPointer.allocate(byteCount: bytes, alignment: 16)
        data.withUnsafeBytes { buffer.copyMemory(from: $0.baseAddress!, byteCount: bytes) }
        var memory: OpaquePointer?
        try check(api.pointee.CreateCpuMemoryInfo(OrtDeviceAllocator, OrtMemTypeDefault, &memory))
        var value: OpaquePointer?
        try shape.withUnsafeBufferPointer { s in
            try check(api.pointee.CreateTensorWithDataAsOrtValue(memory, buffer, bytes, s.baseAddress, shape.count,
                                                                  ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &value))
        }
        self.buffer = buffer
        self.memory = memory!
        self.value = value!
    }

    deinit {
        api.pointee.ReleaseValue(value)
        api.pointee.ReleaseMemoryInfo(memory)
        buffer.deallocate()
    }
}
