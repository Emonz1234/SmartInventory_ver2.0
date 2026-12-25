import React, { useCallback, useEffect, useRef, useState } from "react";
import { useLanguage, formatDateTime, systemText } from "./i18n";
import { StatusBadge } from "./ui.jsx";

// Each Simulation controller drives one cabinet group of six racks.
const groupOf = (rack) => Math.floor((Number(rack.address) - 1) / 6) + 1;
const LOCKED = ["ERROR", "RECOVERING", "STOPPED", "COMMUNICATION_LOST"];
const SENSOR_FAULTS = {
  1: ["vật cản", "obstruction"],
  2: ["rack bị lệch", "skewed rack"],
  3: ["quá tải động cơ", "motor overload"],
};
const ERROR_CODES = {
  OBSTRUCTED: ["Cảm biến phát hiện vật cản trên lối đi khi rack đang di chuyển.", "A sensor detected an obstruction in the aisle while a rack was moving."],
  SKEWED: ["Rack bị lệch ray/nghiêng trong lúc di chuyển.", "A rack went off its rail or tilted while moving."],
  MOTOR_OVERLOAD: ["Động cơ rack bị quá tải (kẹt cơ khí hoặc tải quá nặng).", "A rack motor is overloaded (mechanical jam or excessive load)."],
  "Active hardware breakdown": ["Rack đang có lỗi phần cứng (vật cản / lệch / quá tải) nên lệnh di chuyển bị dừng.", "A rack has an active hardware fault (obstruction / skew / overload), so movement stopped."],
  COMMUNICATION_LOST: ["Mất liên lạc giữa IPC và Simulation trong lúc đang thực hiện lệnh.", "The IPC lost contact with the Simulation while a command was running."],
  SENSOR_TIMEOUT: ["Lệnh chạy quá 90 giây mà không hoàn tất; IPC đã dừng tủ để đảm bảo an toàn.", "The command ran over 90 seconds without completing; the IPC stopped the cabinet for safety."],
  OPERATOR_STOP: ["Người vận hành đã dừng khẩn tủ.", "An operator issued an emergency stop."],
  STATE_MISMATCH: ["Trạng thái Simulation không khớp lệnh IPC đang theo dõi (Simulation khởi động lại hoặc đổi lệnh giữa chừng).", "The Simulation state does not match the command the IPC tracks (restart or command change mid-run)."],
  REFERENCE_LOST: ["Mất vị trí tham chiếu của các rack.", "The racks lost their position reference."],
  TRANSACTION_UNCERTAIN: ["Giao dịch tại IPC chưa xác định được kết quả.", "The IPC transaction outcome is uncertain."],
  HARDWARE_FAULT: ["Thiết bị báo lỗi phần cứng.", "The device reported a hardware fault."],
};
const CLASSIFICATIONS = {
  RECOVERABLE: ["Có thể tiếp tục sau khi xóa lỗi.", "Can resume once the fault is cleared."],
  REQUIRES_CONFIRMATION: ["Cần xác nhận đã kiểm tra tại chỗ trước khi tiếp tục.", "Requires on-site inspection confirmation before resuming."],
  REQUIRES_HOME: ["Vị trí rack không còn tin cậy; phải đưa tủ về HOME.", "Rack positions are untrusted; the cabinet must be homed."],
  FATAL: ["Lỗi nghiêm trọng, tủ bị khóa; không thể khôi phục từ xa.", "Fatal fault; the cabinet is locked and cannot be recovered remotely."],
};
const STATES = {
  ERROR: ["đang lỗi", "fault"],
  RECOVERING: ["đã xóa lỗi, chờ khôi phục", "fault cleared, awaiting recovery"],
  STOPPED: ["đã hủy lệnh, tủ đang dừng", "command aborted, cabinet stopped"],
  COMMUNICATION_LOST: ["mất liên lạc", "communication lost"],
};
const RECOVERY = {
  RESUME: [["Tiếp tục lệnh", "Resume command"], ["Tiếp tục lệnh đang dở từ vị trí hiện tại.", "Continue the interrupted command from the current position."]],
  HOME: [["Đưa tủ về HOME", "Home cabinet"], ["Hủy lệnh dở và đưa các rack về vị trí gốc.", "Cancel the interrupted command and return racks to home."]],
  ABORT: [["Hủy lệnh dở", "Abort command"], ["Hủy lệnh đang dở, tủ dừng tại chỗ; sau đó cần đưa tủ về HOME.", "Cancel the interrupted command and stop in place; home the cabinet afterwards."]],
  REQUEST_STATE: [["Kiểm tra lại trạng thái", "Re-check state"], ["Yêu cầu Simulation gửi lại trạng thái mới nhất.", "Ask the Simulation for its latest state."]],
};
const TELEMETRY = {
  is_obstructed: [["Có vật cản", "Obstruction detected"], ["Cảm biến rack báo có vật cản trên lối đi.", "The rack sensor reports an obstruction in the aisle."], ["Kiểm tra và dọn vật cản trên lối đi của rack.", "Inspect and clear the rack aisle."]],
  is_skewed: [["Rack bị lệch", "Rack skewed"], ["Cảm biến báo rack lệch ray/nghiêng.", "The sensor reports the rack is off-rail or tilted."], ["Căn chỉnh lại rack trên ray trước khi di chuyển.", "Realign the rack on its rail before moving it."]],
  is_overload_motor: [["Quá tải động cơ", "Motor overload"], ["Dòng động cơ vượt ngưỡng (kẹt cơ khí hoặc tải quá nặng).", "Motor current exceeds the limit (jam or excessive load)."], ["Kiểm tra kẹt cơ khí, giảm tải trên rack.", "Check for mechanical jams and reduce the rack load."]],
  smoke: [["Phát hiện khói", "Smoke detected"], ["Cảm biến khói của rack đang kích hoạt.", "The rack smoke sensor is active."], ["Kiểm tra ngay khu vực tủ theo quy trình phòng cháy.", "Inspect the cabinet area immediately following fire procedures."]],
};

const pick = (pair, t) => t(pair[0], pair[1]);
const rackName = (rack, t) => rack.name || t(`Rack ${rack.rack_index ?? rack.address}`, `Rack ${rack.rack_index ?? rack.address}`);

export function diagnose(rack, t, cabinet = [rack]) {
  const issues = [];
  const group = groupOf(rack);
  const add = (issue) => issues.push({ scope: "group", actions: [], details: [], ...issue });
  const local = (issue) => add({ ...issue, scope: "rack", rack });
  const check = { type: "recovery", action: "REQUEST_STATE", rack };
  if (!rack.ipc_id)
    return [{ key: "unassigned", scope: "group", severity: "Warning", actions: [], details: [],
      title: t("Tủ chưa được gán IPC", "Cabinet has no IPC"),
      reason: t("Không có IPC nào điều khiển tủ này.", "No IPC controls this cabinet."),
      steps: [t("Gán tủ cho một IPC trong mục Cấu hình tủ / rack.", "Assign the cabinet to an IPC in Cabinet / rack configuration.")] }];
  if (!rack.online)
    return [{ key: "offline", scope: "group", severity: "Error", actions: [], details: [],
      title: t("IPC mất kết nối với Server", "IPC is disconnected from the Server"),
      reason: t(`IPC ${rack.ipc_id} không gửi heartbeat trong 45 giây qua, Server không thể gửi lệnh.`, `IPC ${rack.ipc_id} sent no heartbeat in the last 45 seconds; the Server cannot send commands.`),
      steps: [
        t("Kiểm tra chương trình IPCSIM trên máy IPC còn đang chạy.", "Check that IPCSIM is still running on the IPC machine."),
        t("Kiểm tra mạng và MQTT broker (địa chỉ, cổng, TLS, tài khoản).", "Check the network and MQTT broker (host, port, TLS, credentials)."),
        t("Khi IPC kết nối lại, trạng thái tự cập nhật trong khoảng 10 giây.", "Once the IPC reconnects, status refreshes within about 10 seconds."),
      ] }];
  if (!rack.serial_connected)
    add({ key: "serial", severity: "Error",
      title: t("IPC mất kết nối Serial với Simulation", "IPC Serial link to the Simulation is down"),
      reason: t("IPC không mở được cổng Serial tới Simulation nên không thể điều khiển tủ.", "The IPC cannot open its Serial port to the Simulation, so it cannot drive the cabinet."),
      steps: [
        t("Mở ứng dụng Simulation và kiểm tra cặp cổng COM ảo đang hoạt động.", "Open the Simulation app and check the virtual COM port pair is active."),
        t("Đối chiếu cổng SERIAL_PORT của IPCSIM với cổng của Simulation.", "Make sure the IPCSIM SERIAL_PORT matches the Simulation port."),
        t("Khởi động lại IPCSIM nếu cổng đã sẵn sàng mà vẫn mất kết nối.", "Restart IPCSIM if the port is ready but the link stays down."),
      ] });
  const fault = rack.simulation_fault;
  const sensors = Object.entries(fault?.sensor_faults || {});
  if (fault && !fault.online)
    add({ key: "sim-lost", severity: "Error",
      title: t(`Simulation tủ ${group} không phản hồi`, `Simulation cabinet ${group} is not responding`),
      reason: t("IPC không nhận được trạng thái từ Simulation của nhóm tủ này trong 8 giây; mọi lệnh tới tủ bị khóa.", "The IPC received no state from this cabinet group's Simulation for 8 seconds; all commands are locked.")
        + (fault.previous_state ? " " + t(`Trạng thái trước khi mất liên lạc: ${fault.previous_state}.`, `State before the loss: ${fault.previous_state}.`) : ""),
      steps: [
        t("Kiểm tra nhóm tủ đang được bật (Start) trong ứng dụng Simulation.", "Check the cabinet group is started in the Simulation app."),
        t("Kiểm tra cổng Serial của nhóm tủ này.", "Check this cabinet group's Serial port."),
        t("Bấm “Kiểm tra lại trạng thái”; nếu lệnh bị gián đoạn, chọn phương án khôi phục khi nút hiện ra.", "Press “Re-check state”; if a command was interrupted, choose a recovery option once offered."),
      ],
      actions: [check] });
  else if (fault) {
    sensors.forEach(([address, codes]) =>
      add({ key: `sensor-${address}`, severity: "Error",
        title: t(`Rack ${address}: `, `Rack ${address}: `) + codes.map((code) => pick(SENSOR_FAULTS[code] || [String(code), String(code)], t)).join(", "),
        reason: t("Cảm biến của rack đang báo lỗi; IPC khóa mọi lệnh di chuyển của tủ cho tới khi lỗi được xóa.", "The rack sensor reports a fault; the IPC blocks all cabinet movement until it is cleared."),
        steps: [
          t("Kiểm tra trực tiếp rack: dọn vật cản, căn chỉnh rack hoặc kiểm tra động cơ.", "Inspect the rack: clear obstructions, realign it or check the motor."),
          t("Xóa lỗi của rack này trong ứng dụng Simulation.", "Clear this rack's fault in the Simulation app."),
          t("Bấm “Kiểm tra lại trạng thái” rồi chọn phương án khôi phục.", "Press “Re-check state”, then choose a recovery option."),
        ],
        actions: [check] }));
    if (LOCKED.includes(fault.system_state)) {
      const allowed = fault.allowed_actions || [];
      const steps = [];
      if (!fault.cleared && !sensors.length)
        steps.push(t("Lỗi chưa được xóa: xử lý nguyên nhân rồi bấm Xóa lỗi trên Simulation.", "The fault is not cleared: fix the cause, then clear it in the Simulation."));
      if (fault.classification === "FATAL")
        steps.push(t("Kiểm tra cơ khí tại chỗ và khởi động lại Simulation để tủ về HOME.", "Inspect the mechanics on site and restart the Simulation to home the cabinet."));
      else if (allowed.length)
        steps.push(t("Chọn một phương án khôi phục bên dưới.", "Choose a recovery option below."));
      else if (fault.cleared)
        steps.push(t("Chờ rack dừng hẳn và cảm biến trở lại bình thường, rồi bấm “Kiểm tra lại trạng thái”.", "Wait until racks stop and sensors are normal, then press “Re-check state”."));
      const last = fault.last_recovery;
      add({ key: "sim-locked", severity: "Error",
        title: t(`Tủ ${group}: `, `Cabinet ${group}: `) + pick(STATES[fault.system_state], t),
        reason: ERROR_CODES[fault.error_code] ? pick(ERROR_CODES[fault.error_code], t) : t(`Mã lỗi: ${fault.error_code || "không rõ"}.`, `Error code: ${fault.error_code || "unknown"}.`),
        details: [
          fault.classification && [t("Mức độ", "Severity"), pick(CLASSIFICATIONS[fault.classification] || [fault.classification, fault.classification], t)],
          fault.error_code && [t("Mã lỗi", "Error code"), fault.error_code],
          fault.rack_id && [t("Rack phát hiện lỗi", "Faulted rack"), fault.rack_id],
          fault.operation && [t("Lệnh bị gián đoạn", "Interrupted command"), fault.operation],
          [t("Vị trí rack tin cậy", "Rack position trusted"), fault.position_trusted ? t("Có", "Yes") : t("Không", "No")],
          [t("Đã xóa lỗi tại Simulation", "Cleared at Simulation"), fault.cleared ? t("Có", "Yes") : t("Chưa", "No")],
        ].filter(Boolean),
        note: last && (last.ok
          ? t(`Yêu cầu ${last.action} lúc ${formatDateTime(last.at)} đã được IPC chấp nhận.`, `${last.action} requested at ${formatDateTime(last.at)} was accepted by the IPC.`)
          : t(`Yêu cầu ${last.action} lúc ${formatDateTime(last.at)} bị IPC từ chối: ${last.error}`, `${last.action} requested at ${formatDateTime(last.at)} was rejected by the IPC: ${last.error}`)),
        steps,
        actions: [...allowed.map((action) => ({ type: "recovery", action, rack, fault })), ...(allowed.length ? [] : [check])] });
    } else if (fault.position_trusted === false)
      add({ key: "sim-reference", severity: "Warning",
        title: t(`Tủ ${group}: vị trí rack chưa được xác minh`, `Cabinet ${group}: rack positions unverified`),
        reason: t("IPC chưa tin cậy vị trí các rack nên từ chối lệnh mới.", "The IPC does not trust rack positions and rejects new commands."),
        steps: [t("Kiểm tra vị trí rack tại Simulation rồi bấm “Kiểm tra lại trạng thái”.", "Verify rack positions in the Simulation, then press “Re-check state”.")],
        actions: [check] });
  } else if (rack.simulation_connected === false)
    add({ key: "sim-offline", severity: "Warning",
      title: t(`Simulation nhóm tủ ${group} chưa kết nối`, `Simulation for cabinet group ${group} is not connected`),
      reason: t("IPC chưa nhận được trạng thái từ Simulation của nhóm tủ này nên chặn mọi lệnh.", "The IPC has no state from this group's Simulation, so it blocks all commands."),
      steps: [
        t("Bật nhóm tủ này trong Simulation trên cổng Serial của IPC.", "Start this cabinet group in the Simulation on the IPC Serial port."),
        t("Bấm “Kiểm tra lại trạng thái”.", "Press “Re-check state”."),
      ],
      actions: [check] });
  if (rack.configuration_status === "pending_simulator")
    add({ key: "pending-simulator", severity: "Warning",
      title: t("Simulation chưa hỗ trợ nhóm tủ này", "Simulation does not support this cabinet group"),
      reason: t("Cấu hình tủ đang chờ Simulation hỗ trợ nên không nhận lệnh.", "The cabinet configuration waits for Simulation support and accepts no commands."),
      steps: [t("Cập nhật Simulation cho nhóm tủ, hoặc chuyển tủ sang nhóm được hỗ trợ trong Cấu hình tủ / rack.", "Update the Simulation for this group, or move the cabinet to a supported group in Cabinet / rack configuration.")] });
  if (rack.synchronized === false)
    add({ key: "sync", severity: "Warning",
      title: t("Dữ liệu IPC chưa đồng bộ", "IPC data is not synchronized"),
      reason: t("Phiên bản dữ liệu trên IPC chưa khớp Server; lệnh mới bị chặn tới khi đồng bộ xong.", "The IPC data revision does not match the Server; new commands wait for synchronization."),
      steps: [
        t("Thường tự hết sau vài giây kể từ lần thay đổi dữ liệu gần nhất.", "This usually clears a few seconds after the latest data change."),
        t("Nếu kéo dài, kiểm tra log IPCSIM (lỗi sync / ack) và kết nối MQTT.", "If it persists, check the IPCSIM log (sync / ack errors) and the MQTT link."),
      ] });

  const alarms = rack.active_alarms || [];
  const covered = new Set();
  const ack = (codes) =>
    alarms.filter((a) => codes.includes(a.code) && !a.acknowledged).map((alarm) => (covered.add(alarm.id), { type: "ack", alarm, rack }));
  // Sensor faults already explained by the Simulation fault context are not repeated.
  const sensorReported = sensors.some(([address]) => String(address) === String(rack.address));
  Object.entries(TELEMETRY).forEach(([field, [title, reason, step]]) => {
    if (!rack[field] || (sensorReported && field !== "smoke")) return;
    local({ key: field, severity: "Error", title: pick(title, t), reason: pick(reason, t),
      steps: [pick(step, t), t("Sau khi xử lý, xác nhận cảnh báo để ghi nhận đã kiểm tra.", "After fixing it, acknowledge the alarm to record the inspection.")],
      actions: ack([field]) });
  });
  const temperature = Number(rack.temperature), humidity = Number(rack.humidity);
  const hot = alarms.some((a) => a.code === "temperature") || temperature >= 35;
  const humid = alarms.some((a) => a.code === "humidity") || humidity >= 80;
  if (hot || humid)
    local({ key: "environment", severity: "Warning",
      title: hot ? t("Nhiệt độ rack vượt ngưỡng", "Rack temperature too high") : t("Độ ẩm rack vượt ngưỡng", "Rack humidity too high"),
      reason: t(`Nhiệt độ ${Number.isFinite(temperature) ? temperature : "—"} °C, độ ẩm ${Number.isFinite(humidity) ? humidity : "—"} % (ngưỡng mặc định 35 °C / 80 %).`, `Temperature ${Number.isFinite(temperature) ? temperature : "—"} °C, humidity ${Number.isFinite(humidity) ? humidity : "—"} % (default limits 35 °C / 80 %).`),
      steps: [
        t("Gửi lệnh thông gió cho rack.", "Send a ventilation command to the rack."),
        t("Kiểm tra điều hòa / quạt khu vực tủ nếu chỉ số không giảm.", "Check the area air conditioning / fans if readings do not drop."),
      ],
      actions: [{ type: "command", command: "VENTILATE", rack }, ...ack(["temperature", "humidity"])] });
  const rest = alarms.filter((a) => !a.acknowledged && !covered.has(a.id));
  if (rest.length)
    local({ key: "alarms", severity: rest.some((a) => a.severity === "critical") ? "Error" : "Warning",
      title: t("Cảnh báo chưa được xác nhận", "Unacknowledged alarms"),
      reason: rest.map((a) => `${systemText(a.code, "alarm")} (${systemText(a.severity)}, ${formatDateTime(a.created_at)})`).join("; "),
      steps: [t("Kiểm tra nguyên nhân tại tủ rồi xác nhận cảnh báo.", "Inspect the cause at the cabinet, then acknowledge the alarm.")],
      actions: rest.map((alarm) => ({ type: "ack", alarm, rack })) });

  // OPRSTT state -2: the Simulation rejected the last command or a movement
  // failed. It stays latched until a later command completes, so the cause is
  // derived from the unresolved command, the rack sensors and the rack positions.
  const op = rack.pending_operation;
  const kind = op && systemText(op.kind, "kind");
  const rejected = Number(rack.state) === -2;
  const manual = op && !["PUT", "PICK", "ADJUST"].includes(op.kind);
  const done = op && op.state === "sent" && op.execution_state === "completed";
  const stuck = op && (["fault", "timeout", "rejected"].includes(op.execution_state) || ["uncertain", "expired"].includes(op.state));
  if (op && (stuck || done || rejected)) {
    const resolvable = ["sent", "uncertain", "expired"].includes(op.state);
    add({ key: `operation-${op.id}`, severity: done && !rejected ? "Warning" : "Error",
      title: rejected
        ? t(`Lệnh bị trùng: lệnh “${kind}” trước đó chưa được xử lý xong`, `Duplicate command: the previous “${kind}” is still unresolved`)
        : done ? t(`Lệnh “${kind}” đã chạy xong, chờ xác nhận`, `“${kind}” command finished, awaiting confirmation`)
        : t(`Lệnh “${kind}” chưa có kết quả cuối`, `“${kind}” command has no final result`),
      reason: (rejected
        ? t("Simulation từ chối lệnh mới vì lệnh dưới đây vẫn đang được Server coi là chưa kết thúc.", "The Simulation rejected the new command because the command below is still unresolved on the Server.")
        : done ? t("Thiết bị đã báo hoàn tất nhưng kết quả chưa được ghi nhận.", "The device reported completion but the outcome is not recorded.")
        : op.state === "expired"
          ? t("Lệnh hết hạn mà IPC chưa thực hiện.", "The command expired before the IPC executed it.")
        : op.state === "uncertain"
          ? t("Server không xác định được IPC đã nhận lệnh hay chưa (mất gói hoặc mất kết nối).", "The Server cannot tell whether the IPC received the command (lost packet or link).")
        : op.execution_state === "timeout"
          ? t("Thiết bị không báo hoàn tất trong thời gian cho phép.", "The device did not report completion in time.")
          : t("Thiết bị báo lỗi hoặc từ chối khi thực hiện lệnh.", "The device reported a fault or rejected the command."))
        + " " + t("IPC sẽ không nhận lệnh mới cho tới khi lệnh này được xử lý.", "The IPC accepts no new command until this one is resolved."),
      details: [
        [t("Lệnh", "Command"), kind],
        [t("Rack", "Rack"), [op.cabinet, op.rack].filter(Boolean).join(" · ") || op.rack_id],
        [t("Trạng thái", "State"), `${systemText(op.state)} / ${systemText(op.execution_state)}`],
        [t("Tạo lúc", "Created"), formatDateTime(op.created_at)],
      ],
      steps: resolvable ? [
        t("Kiểm tra thực tế tủ xem lệnh trên có diễn ra không.", "Check at the cabinet whether the command above actually happened."),
        ...(done && manual ? [t("Nếu đã diễn ra, bấm “Xác nhận lệnh đã hoàn tất”.", "If it did, press “Confirm command completed”.")] : []),
        t("Nếu không diễn ra hoặc lệnh bị trùng, bấm “Xóa lệnh đang trùng” (ghi nhận không thành công, tồn kho không thay đổi), rồi gửi lại lệnh cần thiết.", "If it did not, or the command is a duplicate, press “Clear duplicate command” (recorded as failed, stock unchanged), then send the command you need again."),
      ] : [t("Lệnh chưa tới thiết bị; IPC sẽ tự hủy nếu không phản hồi trong 30 giây.", "The command has not reached the device; it is cancelled automatically if the IPC does not answer within 30 seconds.")],
      actions: resolvable ? [
        ...(done && manual ? [{ type: "resolve", operation: op, rack }] : []),
        { type: "fail", operation: op, rack, label: ["Xóa lệnh đang trùng", "Clear duplicate command"] },
      ] : [] });
  } else if (rejected && !(fault && LOCKED.includes(fault.system_state))) {
    const peers = cabinet.filter((row) => row.cabinet_id === rack.cabinet_id);
    const moving = (row) => Number(row.movement_speed) > 0;
    const home = (row) => row.displacement != null && Number(row.displacement) === 0 && Number(row.is_endpoint) === 1 && !moving(row);
    const broken = peers.filter((row) => ["is_obstructed", "is_skewed", "is_overload_motor"].some((field) => row[field]));
    const misplaced = peers.filter((row) => row.is_endpoint != null && Number(row.is_endpoint) === 0 && !moving(row));
    const names = broken.map((row) => rackName(row, t)).concat(sensors.map(([address]) => `Rack ${address}`)).join(", ");
    if (broken.length || sensors.length)
      local({ key: "rejected-hardware", severity: "Error",
        title: t("Lệnh bị từ chối do rack lỗi phần cứng", "Command rejected by a rack hardware fault"),
        reason: t(`Simulation không di chuyển tủ khi có rack báo lỗi phần cứng: ${names}.`, `The Simulation does not move the cabinet while a rack reports a hardware fault: ${names}.`),
        steps: [
          t("Đến tủ kiểm tra thủ công từng rack trên: vật cản trên lối đi, rack lệch ray, động cơ kẹt hoặc quá tải.", "Inspect each rack above by hand on site: aisle obstructions, off-rail racks, jammed or overloaded motors."),
          t("Khắc phục rồi xóa lỗi rack trên Simulation.", "Fix the cause, then clear the rack fault in the Simulation."),
          t("Tích xác nhận đã kiểm tra thủ công và bấm “Kiểm tra lại trạng thái”.", "Tick the manual inspection confirmation and press “Re-check state”."),
        ],
        actions: [{ type: "recovery", action: "REQUEST_STATE", rack, confirm: true }] });
    else if (misplaced.length || !peers.every(home))
      local({ key: "rejected-position", severity: "Error",
        title: t("Rack đang ở vị trí không hợp lệ", "Racks are at an invalid position"),
        reason: misplaced.length
          ? t(`Rack dừng giữa hành trình (chưa chạm điểm cuối): ${misplaced.map((row) => rackName(row, t)).join(", ")}. Lệnh mới bị từ chối cho tới khi tủ về HOME.`, `Racks stopped mid-travel (not at an end stop): ${misplaced.map((row) => rackName(row, t)).join(", ")}. New commands are rejected until the cabinet is homed.`)
          : t("Tủ chưa ở vị trí HOME nên Simulation từ chối lệnh vừa gửi.", "The cabinet is not at HOME, so the Simulation rejected the last command."),
        steps: [
          t("Bấm “Đóng tủ (về HOME)” để đưa tất cả rack về vị trí gốc.", "Press “Close cabinet (home)” to return every rack to home."),
          t("Khi mọi rack đã ở HOME, tủ tự chuyển sang Sẵn sàng.", "Once every rack is at HOME, the cabinet turns Ready automatically."),
        ],
        actions: [{ type: "command", command: "CLOSE", rack }] });
    else
      add({ key: "rejected-home", severity: "Warning",
        title: t("Tủ đã ở HOME, đang chuyển sang Sẵn sàng", "Cabinet is at HOME, turning Ready"),
        reason: t("Mọi rack đã ở vị trí gốc và không có lệnh dở; trạng thái từ chối cũ sẽ được xóa ở lần cập nhật kế tiếp.", "Every rack is home and no command is pending; the stale rejection clears on the next update."),
        steps: [t("Bấm “Kiểm tra lại trạng thái” nếu trạng thái chưa tự cập nhật.", "Press “Re-check state” if it does not update by itself.")],
        actions: [check] });
  }
  return issues;
}

function mergeIssues(rows, t, cabinet = rows) {
  const merged = new Map();
  rows.forEach((rack) =>
    diagnose(rack, t, cabinet).forEach((issue) => {
      const key = issue.scope === "rack" ? `${rack.id}:${issue.key}` : issue.key;
      if (!merged.has(key))
        merged.set(key, rows.length > 1 && issue.scope === "rack" ? { ...issue, title: `${rackName(rack, t)} – ${issue.title}` } : issue);
    }),
  );
  return [...merged.values()].sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "Error" ? -1 : 1));
}

function FaultAction({ action, api, can, t, onDone }) {
  const [busy, setBusy] = useState(false),
    [armed, setArmed] = useState(false),
    [confirmed, setConfirmed] = useState(false),
    [error, setError] = useState(null);
  const source = action.rack.source_type;
  const permission = action.type === "resolve" ? "cabinet.control" : { recovery: "cabinet.control", command: "cabinet.control", ack: "alarm.acknowledge",
    fail: ["PUT", "PICK", "ADJUST"].includes(action.operation?.kind) ? "inventory.move" : "cabinet.control" }[action.type];
  const needsConfirm = action.confirm || (action.type === "recovery" && ["RESUME", "HOME"].includes(action.action));
  const label = action.type === "recovery" ? pick(RECOVERY[action.action][0], t)
    : action.type === "command" ? (action.command === "CLOSE" ? t("Đóng tủ (về HOME)", "Close cabinet (home)") : t("Thông gió", "Ventilate"))
    : action.type === "ack" ? t(`Tiếp nhận cảnh báo: ${systemText(action.alarm.code, "alarm")}`, `Acknowledge: ${systemText(action.alarm.code, "alarm")}`)
    : action.type === "resolve" ? t("Xác nhận lệnh đã hoàn tất", "Confirm command completed")
    : armed ? t("Bấm lần nữa để ghi nhận không thành công", "Click again to record as failed") : action.label ? pick(action.label, t) : t("Ghi nhận không thành công", "Record as failed");
  const hint = action.type === "recovery" ? pick(RECOVERY[action.action][1], t) : null;
  async function run() {
    if (action.type === "fail" && !armed) return setArmed(true);
    setBusy(true);
    setError(null);
    try {
      if (action.type === "recovery")
        await api(`racks/${action.rack.id}/recovery`, "POST", { action: action.action, fault_id: action.fault?.fault_id, confirmed });
      else if (action.type === "command")
        await api(`racks/${action.rack.id}/commands`, "POST", { command: action.command, request_key: crypto.randomUUID() });
      else if (action.type === "ack")
        await api(`alarms/${action.alarm.id}/acknowledge`, "POST", {});
      else if (action.type === "resolve")
        await api(`operations/${action.operation.id}/confirm`, "POST", { success: true,
          note: t("Xác nhận từ Chi tiết lỗi: lệnh đã diễn ra tại tủ.", "Confirmed from Fault details: the command happened at the cabinet.") });
      else
        await api(`operations/${action.operation.id}/confirm`, "POST", { success: false,
          note: t("Ghi nhận không thành công từ Chi tiết lỗi: thao tác không diễn ra tại tủ.", "Recorded as failed from Fault details: the action did not happen at the cabinet.") });
      onDone(action.type === "recovery"
        ? t(`Đã gửi yêu cầu “${label}” tới IPC. Kết quả sẽ hiện tại đây sau vài giây.`, `Sent “${label}” to the IPC. The result appears here in a few seconds.`)
        : t(`Đã thực hiện “${label}”.`, `Done: “${label}”.`));
    } catch (exc) {
      setError(exc.message || String(exc));
    } finally {
      setBusy(false);
      setArmed(false);
    }
  }
  if (!can(permission, source)) return null;
  return (
    <div className="fault-action">
      {needsConfirm && (
        <label>
          <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
          {action.confirm ? t("Tôi đã kiểm tra thủ công tại tủ: rack không vướng, không lệch ray, động cơ bình thường.", "I inspected the cabinet by hand: racks clear, on their rails, motors normal.") : t("Tôi đã kiểm tra tại chỗ: cảm biến bình thường, rack không vướng, vị trí tham chiếu đúng.", "I inspected on site: sensors normal, racks clear, reference position correct.")}
        </label>
      )}
      <button
        className={action.type === "fail" || action.action === "ABORT" ? "secondary" : ""}
        disabled={busy || (needsConfirm && !confirmed)}
        onClick={run}
        title={hint || undefined}
      >
        {busy ? t("Đang gửi…", "Sending…") : label}
      </button>
      {hint && <small className="muted">{hint}</small>}
      {error && <p role="alert" className="error">{error}</p>}
    </div>
  );
}

// Explains why racks of one cabinet are faulted and offers the fixes the
// Server can perform; refreshes itself so recovery results show up in place.
export function FaultDetails({ racks, api, can }) {
  const lang = useLanguage(),
    t = (vi, en) => (lang === "en" ? en : vi);
  const [rows, setRows] = useState(racks),
    [cabinet, setCabinet] = useState(racks),
    [message, setMessage] = useState(null);
  const ids = racks.map((rack) => rack.id).join(",");
  const first = racks[0];
  const alive = useRef(true);
  const refresh = useCallback(async () => {
    if (!first) return;
    const params = new URLSearchParams({ source_type: first.source_type, cabinet_id: first.cabinet_id, ...(first.ipc_id ? { ipc_id: first.ipc_id } : {}) });
    const fresh = await api(`rack-status?${params}`);
    const wanted = new Set(ids.split(","));
    if (alive.current) {
      setCabinet(fresh);
      setRows(fresh.filter((rack) => wanted.has(String(rack.id))));
    }
  }, [api, ids, first?.source_type, first?.cabinet_id, first?.ipc_id]);
  useEffect(() => {
    alive.current = true;
    const timer = setInterval(() => refresh().catch(() => {}), 5000);
    return () => {
      alive.current = false;
      clearInterval(timer);
    };
  }, [refresh]);
  const issues = mergeIssues(rows, t, cabinet);
  if (!issues.length && !message) return null;
  return (
    <section className="fault-details" aria-label={t("Chi tiết lỗi", "Fault details")}>
      <h3>{t("Chi tiết lỗi", "Fault details")}</h3>
      {message && <p role="status" className="fault-message">{message}</p>}
      {!issues.length && <p className="muted">{t("Không còn lỗi nào được phát hiện.", "No faults detected any more.")}</p>}
      {issues.map((issue) => (
        <article key={`${issue.rack?.id ?? "group"}:${issue.key}`} className={`fault-issue ${issue.severity === "Error" ? "danger" : "warning"}`}>
          <header>
            <StatusBadge value={issue.severity} />
            <strong>{issue.title}</strong>
          </header>
          <p><b>{t("Lý do:", "Reason:")}</b> {issue.reason}</p>
          {issue.details.length > 0 && (
            <dl className="fault-facts">
              {issue.details.map(([label, value]) => (
                <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
              ))}
            </dl>
          )}
          <p><b>{t("Phương án xử lý:", "Suggested fix:")}</b></p>
          <ol>{issue.steps.map((step) => <li key={step}>{step}</li>)}</ol>
          {issue.note && <p className="muted">{issue.note}</p>}
          {issue.actions.length > 0 && (
            <div className="fault-actions">
              {issue.actions.map((action) => (
                <FaultAction
                  key={`${action.type}:${action.action || action.alarm?.id || action.operation?.id || ""}`}
                  action={action}
                  api={api}
                  can={can}
                  t={t}
                  onDone={(text) => {
                    setMessage(text);
                    setTimeout(() => refresh().catch(() => {}), 1500);
                  }}
                />
              ))}
            </div>
          )}
        </article>
      ))}
    </section>
  );
}

export function hasFaults(rows, t = (vi) => vi) {
  return rows.some((rack) => diagnose(rack, t, rows).length > 0);
}
