/**
 * Credential storage for the ClickUp connection.
 *
 * The token is a ClickUp personal API token (pk_...). It is kept in the
 * *user* property store, so it never leaks to other editors of the same
 * spreadsheet and never lands in the sheet itself.
 */

var Auth = (function () {

  function userProps() {
    return PropertiesService.getUserProperties();
  }

  function getToken() {
    return userProps().getProperty(CONFIG.PROP.TOKEN) || '';
  }

  function isConnected() {
    return !!getToken();
  }

  /**
   * Validates a token against ClickUp and, if it works, stores it together
   * with the account it belongs to.
   *
   * @param {string} token A ClickUp personal API token.
   * @return {{user: Object, teams: Array<Object>}}
   */
  function connect(token) {
    token = String(token || '').trim();
    if (!token) throw new Error('Paste your ClickUp API token first.');

    var user = ClickUpClient.callWithToken(token, 'get', '/user').user;
    var teams = ClickUpClient.callWithToken(token, 'get', '/team').teams || [];

    userProps().setProperty(CONFIG.PROP.TOKEN, token);
    userProps().setProperty(CONFIG.PROP.ACCOUNT, JSON.stringify({
      id: user.id,
      username: user.username,
      email: user.email,
      profilePicture: user.profilePicture
    }));

    // Default to the only workspace when there is no ambiguity.
    if (teams.length === 1) setTeam(teams[0].id, teams[0].name);

    return { user: user, teams: teams };
  }

  function disconnect() {
    LiveSync.unregisterAll();
    userProps().deleteProperty(CONFIG.PROP.TOKEN);
    userProps().deleteProperty(CONFIG.PROP.ACCOUNT);
    userProps().deleteProperty(CONFIG.PROP.TEAM);
  }

  function getAccount() {
    var raw = userProps().getProperty(CONFIG.PROP.ACCOUNT);
    return raw ? JSON.parse(raw) : null;
  }

  function setTeam(id, name) {
    userProps().setProperty(CONFIG.PROP.TEAM, JSON.stringify({ id: String(id), name: name }));
  }

  function getTeam() {
    var raw = userProps().getProperty(CONFIG.PROP.TEAM);
    return raw ? JSON.parse(raw) : null;
  }

  /** @return {string} The workspace id, or throws if none is selected yet. */
  function requireTeamId() {
    var team = getTeam();
    if (!team) throw new Error('Pick a ClickUp workspace in the sidebar first.');
    return team.id;
  }

  return {
    getToken: getToken,
    isConnected: isConnected,
    connect: connect,
    disconnect: disconnect,
    getAccount: getAccount,
    setTeam: setTeam,
    getTeam: getTeam,
    requireTeamId: requireTeamId
  };
})();
