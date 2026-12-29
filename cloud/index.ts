import { createQaArmyCloudServer } from "./src/server.js";

const { server, tools } = createQaArmyCloudServer();

export const {
  workspacesList,
  workspacesCreate,
  projectsList,
  projectsCreate,
  testsList,
  testsGet,
  testsCreate,
  testsDelete,
  testsRun,
  testUrl,
  screenGraphCrawl,
  screenGraphGet,
  screenGraphGetScreen,
  screenGraphJourneys,
  runsGet,
  runsEvidence,
  prsList,
  prsGet,
  signalsSend,
  signalsList,
  accountFreeTierStatus,
} = tools;

export default server;
