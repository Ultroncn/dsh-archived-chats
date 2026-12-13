// Use the pinned Host's own event validation, seed markers and replay logic.
// Since 0.3, dsh-session exports the Session contract but construction lives
// in dsh-session-store and takes a writable data object, even when detached.
export async function nativeSessionFactory(ctx, native) {
  const { Session, checkSessionLog } = await native('dsh-session');
  if (Session?.create) return Session;

  const { Session: StoreSession } = await native('dsh-session-store');
  const { ArraySessionData } = await native('dsh-session-data');
  const { PersistedSessionDataService } = await native('dsh-session-data-persisted');
  const service = new PersistedSessionDataService(ctx);
  function construct(mode, id, events, header, cut, eventState) {
    const log = checkSessionLog(id, header, events, cut, eventState);
    return StoreSession.fromData(new ArraySessionData(log, service), { mode });
  }
  return {
    create: (id, events, header, cut) => construct('create', id, events, header, cut, 'snapshot'),
    fromRestore: (...args) => construct('restore', ...args),
  };
}
