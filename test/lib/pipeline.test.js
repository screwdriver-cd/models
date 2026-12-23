'use strict';

const fs = require('fs');
const path = require('path');
const { assert } = require('chai');
const sinon = require('sinon');
const hoek = require('@hapi/hoek');
const schema = require('screwdriver-data-schema');
const rewire = require('rewire');
const dayjs = require('dayjs');
const rewiremock = require('rewiremock/node');
const yamlParser = require('js-yaml');
const YAML_SCHEMA = yamlParser.CORE_SCHEMA.withTags(
    yamlParser.binaryTag,
    yamlParser.mergeTag,
    yamlParser.omapTag,
    yamlParser.pairsTag,
    yamlParser.timestampTag
);

sinon.assert.expose(assert, { prefix: '' });
const YAML_WITH_PROVIDER_FILE_PATH = '../data/yamlWithProviderPath.yaml';
const YAML_WITH_PROVIDER = '../data/yamlWithProvider.yaml';
const SHARED_PROVIDER_YAML = '../data/sharedProvider.yaml';
const PROVIDER_YAML = '../data/provider.yaml';
const PARSED_YAML_WITH_PROVIDER = require('../data/parserWithProvider.json');
const PARSED_YAML = require('../data/parser.json');
const PARSED_YAML_WITH_EXTERNAL_JOBS = require('../data/parserWithExternalJobs.json');
const PARSED_YAML_WITH_PRJOB = require('../data/parserWithPRjob.json');
const PARSED_YAML_WITH_STAGES = require('../data/parserWithStages.json');
const PARSED_YAML_WITH_REQUIRES = require('../data/parserWithRequires.json');
const PARSED_YAML_PR = require('../data/parserWithWorkflowGraphPR.json');
const PARSED_YAML_WITH_ERRORS = require('../data/parserWithErrors.json');
const PARSED_YAML_WITH_SUBSCRIBE = require('../data/parserWithSubscribedScms.json');
const SCM_URL_GITHUB_FOO = 'git@github.com:baz/foo.git';
const SCM_URL_GITHUB_BAR = 'git@github.com:baz/bar.git';
const SCM_URL_GITHUB_BAZ = 'git@github.com:baz/baz.git';
const SCM_URL_GITLAB_FOO = 'git@gitlab.com:baz/foo.git';
const SCM_URL_GITLAB_BAR = 'git@gitlab.com:baz/bar.git';
const SCM_URL_GITLAB_BAZ = 'git@gitlab.com:baz/baz.git';
const SCM_URLS = [SCM_URL_GITHUB_FOO];
const EXTERNAL_PARSED_YAML = hoek.applyToDefaults(PARSED_YAML, {
    annotations: { 'beta.screwdriver.cd/executor': 'screwdriver-executor-k8s' },
    childPipelines: {
        scmUrls: SCM_URLS
    }
});
const NON_CHAINPR_PARSED_YAML = hoek.applyToDefaults(PARSED_YAML_PR, {
    annotations: { 'screwdriver.cd/chainPR': false }
});
const PASSED_YAML_WITH_BUILDCLUSTER = hoek.applyToDefaults(PARSED_YAML, {
    annotations: { 'screwdriver.cd/buildCluster': 'sd1' }
});
const DEFAULT_PAGE = 1;
const MAX_METRIC_GET_COUNT = 1000;
const FAKE_MAX_METRIC_GET_COUNT = 5;
const SCM_CONTEXT_GITHUB = 'github:github.com';
const SCM_CONTEXT_GHEC = 'github:enterprise-cloud.com';
const SCM_CONTEXT_GITLAB = 'gitlab:gitlab.com';
const DEFAULT_COMMIT_SHA = 'aebcdcbdb267ad4395a40aa8b8908f44babd4a18';

/**
 * Load sample data from disk
 * @method loadData
 * @param  {String} name Filename to read (inside data dir)
 * @return {String}      Contents of file
 */
function loadData(name) {
    return fs.readFileSync(path.resolve(__dirname, name), 'utf-8');
}

describe('Pipeline Model', () => {
    let PipelineModel;
    let datastore;
    let pipeline;
    let BaseModel;
    let parserMock;
    let scmMock;
    let jobFactoryMock;
    let userFactoryMock;
    let secretFactoryMock;
    let eventFactoryMock;
    let buildFactoryMock;
    let templateFactoryMock;
    let buildClusterFactoryMock;
    let triggerFactoryMock;
    let pipelineFactoryMock;
    let collectionFactoryMock;
    let tokenFactoryMock;
    let configPipelineMock;
    let childPipelineMock;
    let buildClusterFactory;
    let stageFactoryMock;
    let stageBuildFactoryMock;
    let pipelineTemplateVersionFactoryMock;
    let pipelineTemplateTagFactoryMock;
    let pipelineTemplateFactoryMock;

    const dateNow = 1111111111;
    const scmUri = 'github.com:12345:master';
    const scmContext = SCM_CONTEXT_GITHUB;
    const testId = 123;
    const admins = { batman: true, robin: true };
    const adminUserIds = [44, 55];
    const scmRepo = {
        branch: 'branch',
        url: 'https://host/owner/repo/tree/branch',
        name: 'owner/repo'
    };
    let jobs;
    let pipelineConfig;
    let childPipelineGitHubFooConfig;
    let childPipelineGitHubBarConfig;
    let childPipelineGitHubBazConfig;
    let childPipelineGitLabFooConfig;
    let childPipelineGitLabBarConfig;
    let childPipelineGitLabBazConfig;
    let publishJob;
    let mainJob;
    let blahJob;
    let testJob;
    let pr10;
    let pr3;
    let pr3Info;
    let pr10Info;

    const sdBuildClusters = [
        {
            name: 'sd1',
            managedByScrewdriver: true,
            isActive: true,
            scmContext,
            scmOrganizations: [],
            weightage: 100
        },
        {
            name: 'iOS',
            managedByScrewdriver: false,
            isActive: true,
            scmContext,
            scmOrganizations: ['screwdriver'],
            weightage: 0
        }
    ];

    const externalBuildCluster = {
        name: 'iOS',
        managedByScrewdriver: false,
        isActive: true,
        scmContext,
        scmOrganizations: ['screwdriver']
    };

    let stageMocks;
    let stageBuildMocks;

    const decorateJobMock = job => {
        const decorated = hoek.clone(job);

        decorated.isPR = sinon.stub().returns(false);
        decorated.prNum = null;
        decorated.remove = sinon.stub().resolves(null);
        decorated.update = sinon.stub().resolves(job);

        return decorated;
    };

    const getJobMocks = j => {
        if (Array.isArray(j)) {
            return j.map(decorateJobMock);
        }

        return decorateJobMock(j);
    };

    const decorateStageMock = stage => {
        const decorated = hoek.clone(stage);

        decorated.update = sinon.stub().returns(decorated);
        decorated.remove = sinon.stub().resolves(null);

        return decorated;
    };

    const getStageMocks = s => {
        if (Array.isArray(s)) {
            return s.map(decorateStageMock);
        }

        return decorateStageMock(s);
    };

    const decorateStageBuildMock = stageBuild => {
        const decorated = hoek.clone(stageBuild);

        decorated.remove = sinon.stub().resolves(null);

        return decorated;
    };

    const getStageBuildMocks = sb => {
        if (Array.isArray(sb)) {
            return sb.map(decorateStageBuildMock);
        }

        return decorateStageBuildMock(sb);
    };

    const getUserPermissionMocks = (a, context = scmContext) => {
        userFactoryMock.get.withArgs({ username: a.username, scmContext: context }).resolves({
            unsealToken: sinon.stub().resolves('foo'),
            getPermissions: sinon.stub().resolves({
                push: a.push,
                admin: a.admin
            }),
            username: a.username
        });
    };

    const getChildPipelineMock = config => {
        const mock = {
            ...config,
            state: config.state || 'ACTIVE',
            id: Date.now(),
            configPipelineId: config.configPipelineId || testId,
            remove: sinon.stub().resolves(null),
            sync: sinon.stub().resolves(null),
            update: sinon.stub().resolves(null)
        };

        // Mirror the real Pipeline.deactivate(): merge overrides and set state to INACTIVE.
        mock.deactivate = sinon.stub().callsFake(configOverrides => {
            Object.assign(mock, configOverrides, { state: 'INACTIVE' });

            return Promise.resolve(mock);
        });

        return mock;
    };

    beforeEach(() => {
        childPipelineGitHubFooConfig = {
            scmContext: SCM_CONTEXT_GITHUB,
            scmUri: 'github.com:ownerfoo:main',
            scmRepo: {
                branch: 'main',
                name: 'owner/foo',
                url: 'https://github.com/owner/foo/tree/main',
                rootDir: ''
            }
        };

        childPipelineGitHubBarConfig = {
            scmContext: SCM_CONTEXT_GITHUB,
            scmUri: 'github.com:ownerbar:main',
            scmRepo: {
                branch: 'main',
                name: 'owner/bar',
                url: 'https://github.com/owner/bar/tree/main',
                rootDir: ''
            }
        };

        childPipelineGitHubBazConfig = {
            scmContext: SCM_CONTEXT_GITHUB,
            scmUri: 'github.com:ownerbaz:main',
            scmRepo: {
                branch: 'main',
                name: 'owner/baz',
                url: 'https://github.com/owner/baz/tree/main',
                rootDir: ''
            }
        };

        childPipelineGitLabFooConfig = {
            scmContext: SCM_CONTEXT_GITLAB,
            scmUri: 'gitLab.com:ownerfoo:main',
            scmRepo: {
                branch: 'main',
                name: 'owner/foo',
                url: 'https://gitLab.com/owner/foo/tree/main',
                rootDir: ''
            }
        };

        childPipelineGitLabBarConfig = {
            scmContext: SCM_CONTEXT_GITLAB,
            scmUri: 'gitLab.com:ownerbar:main',
            scmRepo: {
                branch: 'main',
                name: 'owner/bar',
                url: 'https://gitLab.com/owner/bar/tree/main',
                rootDir: ''
            }
        };

        childPipelineGitLabBazConfig = {
            scmContext: SCM_CONTEXT_GITLAB,
            scmUri: 'gitLab.com:ownerbaz:main',
            scmRepo: {
                branch: 'main',
                name: 'owner/baz',
                url: 'https://gitLab.com/owner/baz/tree/main',
                rootDir: ''
            }
        };

        publishJob = getJobMocks({
            id: 99999,
            name: 'publish',
            archived: false
        });

        testJob = getJobMocks({
            id: 100,
            name: 'test',
            description: 'original test job',
            templateId: 1,
            archived: false
        });

        blahJob = getJobMocks({
            id: 99995,
            name: 'blah',
            archived: true
        });

        mainJob = getJobMocks({
            id: 99998,
            name: 'main',
            archived: false
        });

        pr10 = getJobMocks({
            id: 99997,
            name: 'PR-10',
            archived: false
        });

        pr3 = getJobMocks({
            id: 99996,
            name: 'PR-3',
            archived: false
        });

        pr3Info = {
            name: 'PR-3',
            ref: 'abc',
            title: 'Test ref abc',
            username: 'janedoe',
            createTime: '2018-10-10T21:35:31Z',
            url: '/PR-3',
            userProfile: '/janedoe'
        };

        pr10Info = {
            name: 'PR-10',
            ref: 'efg',
            title: 'Test ref efg',
            username: 'johnsmith',
            createTime: '2018-10-10T21:35:31Z',
            url: '/PR-3',
            userProfile: '/johnsmith'
        };

        pr10.isPR.returns(true);
        pr3.isPR.returns(true);
        pr10.prNum = 10;
        pr3.prNum = 3;

        datastore = {
            get: sinon.stub(),
            save: sinon.stub(),
            update: sinon.stub(),
            remove: sinon.stub().resolves(null)
        };
        jobFactoryMock = {
            create: sinon.stub(),
            list: sinon.stub(),
            get: sinon.stub(),
            getPullRequestJobsForPipelineSync: sinon.stub()
        };
        // syncPR loads one PR's jobs with a name search: answer it from the PR jobs a test sets up,
        // keeping the jobs whose name starts with the searched prefix, as the datastore would
        jobFactoryMock.list.withArgs(sinon.match.has('search')).callsFake(async ({ search }) => {
            const prefix = search.keyword.replace(/%$/, '');
            const prJobs = (await jobFactoryMock.getPullRequestJobsForPipelineSync({})) || [];

            return prJobs.filter(j => j.name.startsWith(prefix));
        });
        eventFactoryMock = {
            list: sinon.stub()
        };
        buildFactoryMock = {
            list: sinon.stub(),
            getLatestBuilds: sinon.stub()
        };
        userFactoryMock = {
            get: sinon.stub(),
            list: sinon.stub(),
            getPermissions: sinon.stub()
        };
        secretFactoryMock = {
            list: sinon.stub()
        };
        templateFactoryMock = {};
        pipelineTemplateVersionFactoryMock = {};
        pipelineTemplateTagFactoryMock = {};
        pipelineTemplateFactoryMock = {};
        triggerFactoryMock = {
            list: sinon.stub(),
            create: sinon.stub()
        };
        configPipelineMock = {
            id: 1,
            childPipelines: {
                scmUrls: SCM_URLS
            },
            getConfiguration: sinon.stub().resolves(EXTERNAL_PARSED_YAML),
            update: sinon.stub().resolves(null),
            remove: sinon.stub().resolves(null)
        };
        childPipelineMock = { ...getChildPipelineMock(childPipelineGitHubFooConfig), id: 2 };
        pipelineFactoryMock = {
            getExternalJoinFlag: sinon.stub(),
            getNotificationsValidationErrFlag: sinon.stub(),
            getMaxTotalMergeKeys: sinon.stub(),
            get: sinon.stub().resolves(configPipelineMock),
            update: sinon.stub().resolves(null),
            create: sinon.stub(),
            list: sinon.stub().resolves([]),
            scm: {
                parseUrl: sinon.stub()
            }
        };
        collectionFactoryMock = {
            list: sinon.stub().resolves([])
        };
        tokenFactoryMock = {
            list: sinon.stub()
        };

        scmMock = {
            addWebhook: sinon.stub(),
            getWebhookEventsMapping: sinon.stub().returns({ pr: 'pull_request' }),
            getFile: sinon.stub(),
            decorateUrl: sinon.stub().resolves(scmRepo),
            annotations: sinon.stub(),
            getOpenedPRs: sinon.stub(),
            getPrInfo: sinon.stub(),
            getScmContext: sinon.stub(),
            getReadOnlyInfo: sinon.stub().returns({}),
            getCommitSha: sinon.stub()
        };

        [
            childPipelineGitHubFooConfig,
            childPipelineGitHubBarConfig,
            childPipelineGitHubBazConfig,
            childPipelineGitLabFooConfig,
            childPipelineGitLabBarConfig,
            childPipelineGitLabBazConfig
        ].forEach(cp => {
            scmMock.decorateUrl
                .withArgs(
                    sinon.match({
                        scmUri: cp.scmUri
                    })
                )
                .resolves(cp.scmRepo);
        });

        parserMock = sinon.stub();

        stageMocks = getStageMocks([
            {
                id: 555,
                name: 'outdated',
                pipelineId: 123,
                description: 'Old stage',
                jobIds: [1, 2],
                archived: false
            },
            {
                id: 8888,
                name: 'canary',
                pipelineId: 123,
                description: 'Canary deployment',
                jobIds: [3, 4],
                archived: false
            }
        ]);

        stageBuildMocks = getStageBuildMocks([
            {
                id: 555,
                stageId: 123,
                eventId: 888
            },
            {
                id: 8888,
                stageId: 123,
                eventId: 888
            }
        ]);

        pipelineFactoryMock.getExternalJoinFlag.returns(false);
        pipelineFactoryMock.getNotificationsValidationErrFlag.returns(true);
        pipelineFactoryMock.getMaxTotalMergeKeys.returns(10000);

        buildClusterFactoryMock = {
            list: sinon.stub().resolves([]),
            get: sinon.stub().resolves(externalBuildCluster)
        };
        stageFactoryMock = {
            get: sinon.stub().resolves({ id: 8888, name: 'canary' }),
            list: sinon.stub().resolves(stageMocks),
            create: sinon.stub().resolves({ id: 8889, name: 'deploy' })
        };
        stageBuildFactoryMock = {
            list: sinon.stub().resolves(stageBuildMocks)
        };
        buildClusterFactory = {
            getInstance: sinon.stub().returns(buildClusterFactoryMock)
        };

        rewiremock('../../lib/stageBuildFactory').with({
            getInstance: sinon.stub().returns(stageBuildFactoryMock)
        });
        rewiremock('../../lib/stageFactory').with({
            getInstance: sinon.stub().returns(stageFactoryMock)
        });
        rewiremock('../../lib/buildClusterFactory').with(buildClusterFactory);
        rewiremock('../../lib/tokenFactory').with({
            getInstance: sinon.stub().returns(tokenFactoryMock)
        });
        rewiremock('../../lib/collectionFactory').with({
            getInstance: sinon.stub().returns(collectionFactoryMock)
        });
        rewiremock('../../lib/pipelineFactory').with({
            getInstance: sinon.stub().returns(pipelineFactoryMock)
        });
        rewiremock('screwdriver-config-parser').with({
            parsePipelineYaml: parserMock
        });
        rewiremock('../../lib/triggerFactory').with({
            getInstance: sinon.stub().returns(triggerFactoryMock)
        });
        rewiremock('../../lib/jobFactory').with({
            getInstance: sinon.stub().returns(jobFactoryMock)
        });
        rewiremock('../../lib/eventFactory').with({
            getInstance: sinon.stub().returns(eventFactoryMock)
        });
        rewiremock('../../lib/buildFactory').with({
            getInstance: sinon.stub().returns(buildFactoryMock)
        });
        rewiremock('../../lib/userFactory').with({
            getInstance: sinon.stub().returns(userFactoryMock)
        });
        rewiremock('../../lib/secretFactory').with({
            getInstance: sinon.stub().returns(secretFactoryMock)
        });
        rewiremock('../../lib/templateFactory').with({
            getInstance: sinon.stub().returns(templateFactoryMock)
        });
        rewiremock('../../lib/pipelineTemplateVersionFactory').with({
            getInstance: sinon.stub().returns(pipelineTemplateVersionFactoryMock)
        });
        rewiremock('../../lib/pipelineTemplateTagFactory').with({
            getInstance: sinon.stub().returns(pipelineTemplateTagFactoryMock)
        });
        rewiremock('../../lib/pipelineTemplateFactory').with({
            getInstance: sinon.stub().returns(pipelineTemplateFactoryMock)
        });
        rewiremock.enable();

        // eslint-disable-next-line global-require
        PipelineModel = require('../../lib/pipeline');

        pipelineConfig = {
            datastore,
            id: testId,
            scmUri,
            scmContext,
            scmRepo,
            createTime: dateNow,
            admins,
            adminUserIds,
            scm: scmMock,
            multiBuildClusterEnabled: true
        };

        pipeline = new PipelineModel(pipelineConfig);
    });

    afterEach(() => {
        datastore = null;
        rewiremock.disable();
    });

    it('extends base class', () => {
        rewiremock.disable();
        // eslint-disable-next-line global-require
        PipelineModel = require('../../lib/pipeline');
        // eslint-disable-next-line global-require
        BaseModel = require('../../lib/base');
        pipeline = new PipelineModel(pipelineConfig);
        assert.instanceOf(pipeline, PipelineModel);
        assert.instanceOf(pipeline, BaseModel);

        schema.models.pipeline.allKeys.forEach(key => {
            assert.strictEqual(pipeline[key], pipelineConfig[key]);
        });
    });

    describe('addWebhooks', () => {
        beforeEach(() => {
            getUserPermissionMocks({ username: 'batman', push: true, admin: true });
            getUserPermissionMocks({ username: 'robin', push: true });
            pipeline.admins = { batman: true, robin: true };
            pipeline.update = sinon.stub().resolves('foo');
            scmMock.getReadOnlyInfo
                .withArgs({ scmContext: SCM_CONTEXT_GITLAB })
                .returns({ enabled: true, username: 'sd-buildbot', accessToken: 'tokenRO' });
        });

        it('updates the webhook', () => {
            scmMock.addWebhook.resolves(null);

            return pipeline.addWebhooks('https://api.screwdriver.cd/v4/webhooks').then(() => {
                assert.calledWith(scmMock.addWebhook, {
                    scmUri,
                    scmContext,
                    token: 'foo',
                    scmRepo,
                    actions: [],
                    webhookUrl: 'https://api.screwdriver.cd/v4/webhooks'
                });
            });
        });

        it('updates the webhook when child pipeline is in read-only SCM', () => {
            pipelineConfig.scmContext = 'gitlab:gitlab.com';
            pipelineConfig.configPipelineId = testId;
            pipeline = new PipelineModel(pipelineConfig);
            scmMock.addWebhook.resolves(null);

            return pipeline.addWebhooks('https://api.screwdriver.cd/v4/webhooks').then(() => {
                assert.calledWith(scmMock.addWebhook, {
                    scmUri,
                    scmContext: 'gitlab:gitlab.com',
                    token: 'tokenRO',
                    scmRepo: pipeline.scmRepo,
                    actions: [],
                    webhookUrl: 'https://api.screwdriver.cd/v4/webhooks'
                });
            });
        });

        it('rejects if there is no admins', () => {
            getUserPermissionMocks({ username: 'batman', push: true });

            return pipeline.addWebhooks('https://api.screwdriver.cd/v4/webhooks').then(
                () => assert.fail('should not get here'),
                err => {
                    assert.instanceOf(err, Error);
                    assert.equal(err.isBoom, true);
                    assert.equal(err.output.statusCode, 403);
                    assert.equal(err.message, 'Pipeline has no repository admins');
                }
            );
        });

        it('rejects if there is a failure to update the webhook', () => {
            scmMock.addWebhook.rejects(new Error('error adding webhooks'));

            return pipeline.addWebhooks('https://api.screwdriver.cd/v4/webhooks').then(
                () => assert.fail('should not get here'),
                err => {
                    assert.instanceOf(err, Error);
                    assert.equal(err.message, 'error adding webhooks');
                }
            );
        });

        it('does not addWebhooks if the pipeline is being deleted', () => {
            pipeline.state = 'DELETING';

            return pipeline
                .addWebhooks()
                .then(() => {
                    assert.fail('should not get here');
                })
                .catch(err => {
                    assert.isOk(err);
                    assert.equal(err.message, 'This pipeline is being deleted.');
                });
        });
    });

    describe('sync', () => {
        let publishMock;
        let mainMock;
        let aMock;
        let bMock;
        let externalMock;
        let upstreamMock;
        let downstreamMock;
        let mainModelMock;
        let publishModelMock;
        let setupModelMock;
        let teardownModelMock;
        let aModelMock;
        let bModelMock;
        let setupModelMock2;
        let teardownModelMock2;
        let externalModelMock;
        let upstreamModelMock;
        let downstreamModelMock;
        let stageSetupMock;
        let stageTeardownMock;
        let stageSetupMock2;
        let stageTeardownMock2;
        let parserConfig;

        beforeEach(() => {
            datastore.update.resolves(null);
            scmMock.getFile.resolves(SCM_CONTEXT_GITHUB);
            scmMock.addWebhook.resolves();
            scmMock.getScmContext.withArgs({ hostname: 'github.com' }).returns(SCM_CONTEXT_GITHUB);
            scmMock.getScmContext.withArgs({ hostname: 'gitlab.com' }).returns(SCM_CONTEXT_GITLAB);
            scmMock.getReadOnlyInfo.withArgs({ scmContext: SCM_CONTEXT_GITHUB }).returns({ enabled: false });
            scmMock.getReadOnlyInfo
                .withArgs({ scmContext: SCM_CONTEXT_GITLAB })
                .returns({ enabled: true, username: 'sd-buildbot', accessToken: 'tokenRO' });
            scmMock.getCommitSha.resolves(DEFAULT_COMMIT_SHA);
            pipelineFactoryMock.scm.parseUrl
                .withArgs(
                    sinon.match({
                        checkoutUrl: SCM_URL_GITHUB_FOO
                    })
                )
                .resolves(childPipelineGitHubFooConfig.scmUri);
            pipelineFactoryMock.scm.parseUrl
                .withArgs(
                    sinon.match({
                        checkoutUrl: SCM_URL_GITHUB_BAR
                    })
                )
                .resolves(childPipelineGitHubBarConfig.scmUri);
            pipelineFactoryMock.scm.parseUrl
                .withArgs(
                    sinon.match({
                        checkoutUrl: SCM_URL_GITHUB_BAZ
                    })
                )
                .resolves(childPipelineGitHubBazConfig.scmUri);
            pipelineFactoryMock.scm.parseUrl
                .withArgs(
                    sinon.match({
                        checkoutUrl: SCM_URL_GITLAB_FOO
                    })
                )
                .resolves(childPipelineGitLabFooConfig.scmUri);
            pipelineFactoryMock.scm.parseUrl
                .withArgs(
                    sinon.match({
                        checkoutUrl: SCM_URL_GITLAB_BAR
                    })
                )
                .resolves(childPipelineGitLabBarConfig.scmUri);
            pipelineFactoryMock.scm.parseUrl
                .withArgs(
                    sinon.match({
                        checkoutUrl: SCM_URL_GITLAB_BAZ
                    })
                )
                .resolves(childPipelineGitLabBazConfig.scmUri);
            parserConfig = {
                yaml: SCM_CONTEXT_GITHUB,
                templateFactory: templateFactoryMock,
                buildClusterFactory: buildClusterFactoryMock,
                pipelineTemplateVersionFactory: pipelineTemplateVersionFactoryMock,
                pipelineTemplateTagFactory: pipelineTemplateTagFactoryMock,
                pipelineTemplateFactory: pipelineTemplateFactoryMock,
                notificationsValidationErr: true,
                maxTotalMergeKeys: 10000
            };
            parserMock.withArgs(parserConfig).resolves(PARSED_YAML);
            parserMock
                .withArgs({ ...parserConfig, ...{ yaml: 'yamlcontentwithscmurls' } })
                .resolves(EXTERNAL_PARSED_YAML);
            userFactoryMock.get.resolves({
                getPermissions: sinon.stub().resolves({
                    push: true
                }),
                unsealToken: sinon.stub().resolves('headlesstoken')
            });
            getUserPermissionMocks({ username: 'batman', push: true });
            getUserPermissionMocks({ username: 'robin', push: true });
            pipeline.admins = { batman: true, robin: true };
            pipelineFactoryMock.create.resolves({ id: '98765', sync: sinon.stub().resolves({ id: '98765' }) });
            triggerFactoryMock.list.resolves([]);
            triggerFactoryMock.create.resolves(null);

            mainModelMock = {
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 1,
                name: 'main',
                state: 'ENABLED',
                sha: DEFAULT_COMMIT_SHA
            };
            publishModelMock = {
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 2,
                name: 'publish',
                state: 'ENABLED',
                sha: DEFAULT_COMMIT_SHA
            };
            setupModelMock = {
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 5,
                name: 'stage@canary:setup',
                state: 'ENABLED',
                sha: DEFAULT_COMMIT_SHA
            };
            teardownModelMock = {
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 6,
                name: 'stage@canary:teardown',
                state: 'ENABLED',
                sha: DEFAULT_COMMIT_SHA
            };
            aModelMock = {
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 3,
                name: 'A',
                state: 'ENABLED',
                sha: DEFAULT_COMMIT_SHA
            };
            bModelMock = {
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 4,
                name: 'B',
                state: 'ENABLED',
                sha: DEFAULT_COMMIT_SHA
            };
            setupModelMock2 = {
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 7,
                name: 'stage@deploy:setup',
                state: 'ENABLED',
                sha: DEFAULT_COMMIT_SHA
            };
            teardownModelMock2 = {
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 8,
                name: 'stage@deploy:teardown',
                state: 'ENABLED',
                sha: DEFAULT_COMMIT_SHA
            };
            externalModelMock = {
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 3,
                name: 'main',
                state: 'ENABLED',
                sha: DEFAULT_COMMIT_SHA
            };
            downstreamModelMock = {
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 3,
                name: 'foo',
                state: 'ENABLED',
                sha: DEFAULT_COMMIT_SHA
            };
            upstreamModelMock = {
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 4,
                name: 'bar',
                state: 'ENABLED',
                sha: DEFAULT_COMMIT_SHA
            };
            publishMock = {
                pipelineId: testId,
                name: 'publish',
                permutations: [
                    {
                        commands: [
                            { command: 'npm run bump', name: 'bump' },
                            { command: 'npm publish --tag $NODE_TAG', name: 'publish' },
                            { command: 'git push origin --tags', name: 'tag' }
                        ],
                        environment: { NODE_ENV: 'test', NODE_TAG: 'latest' },
                        image: 'node:4'
                    }
                ],
                sha: DEFAULT_COMMIT_SHA
            };
            mainMock = {
                pipelineId: testId,
                name: 'main',
                permutations: [
                    {
                        commands: [
                            { command: 'npm install', name: 'init' },
                            { command: 'npm test', name: 'test' }
                        ],
                        environment: { NODE_ENV: 'test', NODE_VERSION: '4' },
                        image: 'node:4'
                    },
                    {
                        commands: [
                            { command: 'npm install', name: 'init' },
                            { command: 'npm test', name: 'test' }
                        ],
                        environment: { NODE_ENV: 'test', NODE_VERSION: '5' },
                        image: 'node:5'
                    },
                    {
                        commands: [
                            { command: 'npm install', name: 'init' },
                            { command: 'npm test', name: 'test' }
                        ],
                        environment: { NODE_ENV: 'test', NODE_VERSION: '6' },
                        image: 'node:6'
                    }
                ],
                sha: DEFAULT_COMMIT_SHA
            };
            aMock = {
                pipelineId: testId,
                name: 'a',
                permutations: [
                    {
                        commands: [{ command: 'echo hi', name: 'echo' }],
                        environment: { NODE_ENV: 'test', NODE_VERSION: '4' },
                        image: 'node:4'
                    }
                ],
                sha: DEFAULT_COMMIT_SHA
            };
            bMock = {
                pipelineId: testId,
                name: 'b',
                permutations: [
                    {
                        commands: [{ command: 'echo bye', name: 'echo' }],
                        environment: { NODE_ENV: 'test', NODE_VERSION: '4' },
                        image: 'node:4'
                    }
                ],
                sha: DEFAULT_COMMIT_SHA
            };
            externalMock = {
                pipelineId: testId,
                name: 'main',
                permutations: [
                    {
                        commands: [
                            { command: 'npm run bump', name: 'bump' },
                            { command: 'npm publish --tag $NODE_TAG', name: 'publish' },
                            { command: 'git push origin --tags', name: 'tag' }
                        ],
                        environment: { NODE_ENV: 'test', NODE_TAG: 'latest' },
                        image: 'node:4'
                    }
                ],
                sha: DEFAULT_COMMIT_SHA
            };
            downstreamMock = {
                pipelineId: testId,
                name: 'foo',
                permutations: [
                    {
                        commands: [
                            { command: 'npm run bump', name: 'bump' },
                            { command: 'npm publish --tag $NODE_TAG', name: 'publish' },
                            { command: 'git push origin --tags', name: 'tag' }
                        ],
                        environment: { NODE_ENV: 'test', NODE_TAG: 'latest' },
                        image: 'node:4'
                    }
                ],
                sha: DEFAULT_COMMIT_SHA
            };
            upstreamMock = {
                pipelineId: testId,
                name: 'bar',
                permutations: [
                    {
                        commands: [
                            { command: 'npm run bump', name: 'bump' },
                            { command: 'npm publish --tag $NODE_TAG', name: 'publish' },
                            { command: 'git push origin --tags', name: 'tag' }
                        ],
                        environment: { NODE_ENV: 'test', NODE_TAG: 'latest' },
                        image: 'node:4'
                    }
                ],
                sha: DEFAULT_COMMIT_SHA
            };
            stageSetupMock = {
                pipelineId: testId,
                name: 'stage@canary:setup',
                permutations: [
                    {
                        commands: [{ name: 'announce', command: 'post banner' }],
                        image: 'node:4'
                    }
                ],
                sha: DEFAULT_COMMIT_SHA
            };
            stageTeardownMock = {
                pipelineId: testId,
                name: 'stage@canary:teardown',
                permutations: [
                    {
                        commands: [{ name: 'publish', command: 'publish blog' }],
                        image: 'node:4'
                    }
                ],
                sha: DEFAULT_COMMIT_SHA
            };
            stageSetupMock2 = {
                pipelineId: testId,
                name: 'stage@deploy:setup',
                permutations: [
                    {
                        commands: [{ name: 'announce', command: 'post banner' }],
                        image: 'node:4'
                    }
                ],
                sha: DEFAULT_COMMIT_SHA
            };
            stageTeardownMock2 = {
                pipelineId: testId,
                name: 'stage@deploy:teardown',
                permutations: [
                    {
                        commands: [{ name: 'publish', command: 'publish blog' }],
                        image: 'node:4'
                    }
                ],
                sha: DEFAULT_COMMIT_SHA
            };
        });

        it('create external trigger in datastore for new jobs', () => {
            jobs = [];
            sinon.spy(pipeline, 'update');
            parserMock.withArgs(parserConfig).resolves(PARSED_YAML_WITH_REQUIRES);
            mainMock.permutations.forEach(p => {
                p.requires = ['~pr', '~commit', '~sd@12345:test'];
            });
            publishMock.permutations[0].requires = ['main'];
            jobFactoryMock.list.resolves(jobs);
            jobFactoryMock.create.withArgs(mainMock).resolves(mainModelMock);
            jobFactoryMock.create.withArgs(publishMock).resolves(publishModelMock);

            return pipeline.sync().then(() => {
                assert.calledOnce(pipeline.update);
                assert.calledOnce(triggerFactoryMock.create); // only create for external trigger
                assert.calledWith(triggerFactoryMock.create, {
                    src: '~sd@12345:test',
                    dest: `~sd@${testId}:main`
                });
            });
        });

        it('remove external trigger in datastore if it is not in requires anymore', () => {
            const triggerMock = {
                src: '~sd@8765:oldrequires', // no longer requires
                dest: `~sd@${testId}:main`,
                remove: sinon.stub().resolves(null)
            };

            jobFactoryMock.list.resolves([mainModelMock, publishModelMock]);
            mainModelMock.update.resolves(mainModelMock);
            publishModelMock.update.resolves(publishModelMock);
            triggerFactoryMock.list.onCall(0).resolves([triggerMock]);
            triggerFactoryMock.list.onCall(1).resolves([]);

            return pipeline.sync().then(() => {
                assert.calledOnce(triggerMock.remove);
            });
        });

        it('do not remove external trigger in datastore if still in requires', () => {
            const triggerMock = {
                src: '~sd@12345:test',
                dest: `~sd@${testId}:main`,
                remove: sinon.stub().resolves(null)
            };

            parserMock.withArgs(parserConfig).resolves(PARSED_YAML_WITH_REQUIRES);
            jobFactoryMock.list.resolves([mainModelMock, publishModelMock]);
            mainModelMock.update.resolves(mainModelMock);
            publishModelMock.update.resolves(publishModelMock);
            triggerFactoryMock.list.onCall(0).resolves([triggerMock]);
            triggerFactoryMock.list.onCall(1).resolves([]);

            return pipeline.sync().then(() => {
                assert.notCalled(triggerMock.remove);
                assert.notCalled(triggerFactoryMock.create);
            });
        });

        it('stores workflowGraph to pipeline', () => {
            jobs = [];
            sinon.spy(pipeline, 'update');
            jobFactoryMock.list.resolves(jobs);
            jobFactoryMock.create.withArgs(mainMock).resolves(mainModelMock);
            jobFactoryMock.create.withArgs(publishMock).resolves(publishModelMock);
            jobFactoryMock.create.withArgs(externalMock).resolves(externalModelMock);
            pipelineFactoryMock.get.resolves({
                id: testId,
                scmRepo: {
                    branch: 'branch',
                    name: 'org/repo'
                },
                update: sinon.stub().resolves(null),
                remove: sinon.stub().resolves(null),
                workflowGraph: { nodes: [{ name: '~pr' }, { name: '~commit' }, { name: 'main', id: 3 }] }
            });

            return pipeline.sync().then(() => {
                assert.calledOnce(pipeline.update);
                assert.deepEqual(pipeline.workflowGraph, {
                    nodes: [
                        { name: '~pr' },
                        { name: '~commit' },
                        { name: 'main', id: 1 },
                        { name: 'publish', id: 2 },
                        { name: 'sd@123:main', id: 3 }
                    ],
                    edges: [
                        { src: '~pr', dest: 'main' },
                        { src: '~commit', dest: 'main' },
                        { src: 'main', dest: 'publish' },
                        { src: 'publish', dest: 'sd@123:main' }
                    ]
                });
            });
        });

        it('stores workflowGraph to pipeline with external jobs', () => {
            parserMock.withArgs(parserConfig).resolves(PARSED_YAML_WITH_EXTERNAL_JOBS);
            mainMock.permutations.forEach(p => {
                p.requires = ['~pr', '~commit', 'sd@123:bar'];
            });

            sinon.spy(pipeline, 'update');
            jobFactoryMock.list.resolves([]);
            jobFactoryMock.create.withArgs(mainMock).resolves(mainModelMock);
            jobFactoryMock.create.withArgs(publishMock).resolves(publishModelMock);
            jobFactoryMock.create.withArgs(upstreamMock).resolves(upstreamModelMock);
            jobFactoryMock.create.withArgs(downstreamMock).resolves(downstreamModelMock);

            const mainTriggerMock = [
                {
                    src: 'sd@123:bar',
                    dest: `sd@12345:main`,
                    remove: sinon.stub().resolves(null)
                }
            ];

            triggerFactoryMock.list.onCall(0).resolves(mainTriggerMock);
            triggerFactoryMock.list.onCall(1).resolves([]);

            pipelineFactoryMock.get.resolves({
                id: testId,
                scmRepo: {
                    branch: 'branch',
                    name: 'org/repo'
                },
                update: sinon.stub().resolves(null),
                remove: sinon.stub().resolves(null),
                workflowGraph: {
                    nodes: [{ name: '~pr' }, { name: '~commit' }, { name: 'foo', id: 3 }, { name: 'bar', id: 4 }]
                }
            });

            return pipeline.sync().then(() => {
                assert.calledOnce(pipeline.update);
                assert.deepEqual(pipeline.workflowGraph, {
                    nodes: [
                        { name: '~pr' },
                        { name: '~commit' },
                        { name: 'main', id: 1 },
                        { name: 'publish', id: 2 },
                        { name: 'sd@123:foo', id: 3 },
                        { name: 'sd@123:bar', remoteName: 'org/repo#branch:bar', id: 4 }
                    ],
                    edges: [
                        { src: '~pr', dest: 'main' },
                        { src: '~commit', dest: 'main' },
                        { src: 'main', dest: 'publish' },
                        { src: 'publish', dest: 'sd@123:foo' },
                        { src: 'sd@123:bar', dest: 'main' }
                    ]
                });
            });
        });

        it('stores workflowGraph to pipeline with stage', () => {
            mainMock.permutations[0].requires = ['~pr', '~commit', '~sd@12345:test', 'stage@canary:setup'];
            mainMock.permutations[1].requires = ['~pr', '~commit', '~sd@12345:test', 'stage@canary:setup'];
            mainMock.permutations[2].requires = ['~pr', '~commit', '~sd@12345:test', 'stage@canary:setup'];
            aMock.permutations[0].requires = ['stage@deploy:setup'];
            mainModelMock.update.resolves(mainModelMock);
            publishModelMock.update.resolves(publishModelMock);
            setupModelMock.update.resolves(setupModelMock);
            teardownModelMock.update.resolves(teardownModelMock);
            aModelMock.update.resolves(aModelMock);
            bModelMock.update.resolves(bModelMock);
            setupModelMock2.update.resolves(setupModelMock2);
            teardownModelMock2.update.resolves(teardownModelMock2);
            publishMock.permutations[0].requires = ['main'];
            parserMock.withArgs(parserConfig).resolves(PARSED_YAML_WITH_STAGES);
            jobs = [
                mainModelMock,
                publishModelMock,
                aModelMock,
                bModelMock,
                setupModelMock,
                teardownModelMock,
                setupModelMock2,
                teardownModelMock2
            ];
            sinon.spy(pipeline, 'update');
            jobFactoryMock.list.resolves(jobs);
            jobFactoryMock.create.withArgs(mainMock).resolves(mainModelMock);
            jobFactoryMock.create.withArgs(publishMock).resolves(publishModelMock);
            jobFactoryMock.create.withArgs(stageSetupMock).resolves({
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 50,
                name: 'stage@canary:setup',
                state: 'ENABLED'
            });
            jobFactoryMock.create.withArgs(stageTeardownMock).resolves({
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 51,
                name: 'stage@canary:teardown',
                state: 'ENABLED'
            });
            jobFactoryMock.create.withArgs(aMock).resolves(aModelMock);
            jobFactoryMock.create.withArgs(bMock).resolves(bModelMock);
            jobFactoryMock.create.withArgs(stageSetupMock2).resolves({
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 50,
                name: 'stage@deploy:setup',
                state: 'ENABLED'
            });
            jobFactoryMock.create.withArgs(stageTeardownMock2).resolves({
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 51,
                name: 'stage@deploy:teardown',
                state: 'ENABLED'
            });
            pipelineFactoryMock.get.resolves({
                id: testId,
                update: sinon.stub().resolves(null),
                remove: sinon.stub().resolves(null),
                workflowGraph: {
                    nodes: [
                        { name: '~pr' },
                        { name: '~commit' },
                        { name: 'main', id: 3 },
                        { name: 'stage@canary', stageId: 30 }
                    ]
                }
            });

            return pipeline.sync().then(() => {
                assert.calledOnce(pipeline.update);
                assert.deepEqual(pipeline.workflowGraph, PARSED_YAML_WITH_STAGES.workflowGraph);
                assert.calledWith(stageFactoryMock.create, {
                    name: 'deploy',
                    pipelineId: 123,
                    description: 'Prod deployment',
                    jobIds: [3, 4],
                    setup: 7,
                    teardown: 8
                });
                assert.calledOnce(stageMocks[0].update);
                assert.deepEqual(stageMocks[0], {
                    id: 555,
                    name: 'outdated',
                    pipelineId: 123,
                    description: 'Old stage',
                    jobIds: [1, 2],
                    archived: true,
                    update: stageMocks[0].update,
                    remove: stageMocks[0].remove
                });
                assert.calledOnce(stageMocks[1].update);
                assert.deepEqual(stageMocks[1], {
                    id: 8888,
                    name: 'canary',
                    pipelineId: 123,
                    description: 'Canary deployment',
                    jobIds: [1, 2],
                    setup: 5,
                    teardown: 6,
                    archived: false,
                    requires: ['~pr', '~commit', '~sd@12345:test'],
                    update: stageMocks[1].update,
                    remove: stageMocks[1].remove
                });
            });
        });

        it('adds subscribed pipelines from config to the model', () => {
            jobs = [];
            sinon.spy(pipeline, 'update');
            jobFactoryMock.list.resolves(jobs);
            jobFactoryMock.create.withArgs(mainMock).resolves(mainModelMock);
            jobFactoryMock.create.withArgs(publishMock).resolves(publishModelMock);
            jobFactoryMock.create.withArgs(externalMock).resolves(externalModelMock);
            parserMock.withArgs(parserConfig).resolves(PARSED_YAML_WITH_SUBSCRIBE);

            return pipeline.sync().then(() => {
                assert.deepEqual(pipeline.subscribedScmUrlsWithActions, [
                    { actions: ['commit', 'tags', 'release'], scmUri: childPipelineGitHubFooConfig.scmUri }
                ]);
            });
        });

        it('removes subscribed pipelines from config to the model', () => {
            pipeline = new PipelineModel({
                datastore,
                id: testId,
                scmUri,
                scmContext,
                scmRepo: {
                    branch: 'branch',
                    url: 'https://host/owner/repo/tree/branch',
                    name: 'owner/repo'
                },
                createTime: dateNow,
                admins,
                adminUserIds,
                scm: scmMock,
                multiBuildClusterEnabled: true,
                subscribedScmUrlsWithActions: [{ actions: ['commit', 'tags', 'release'], scmUri: 'foo' }]
            });
            jobs = [];
            sinon.spy(pipeline, 'update');
            jobFactoryMock.list.resolves(jobs);
            jobFactoryMock.create.withArgs(mainMock).resolves(mainModelMock);
            jobFactoryMock.create.withArgs(publishMock).resolves(publishModelMock);
            jobFactoryMock.create.withArgs(externalMock).resolves(externalModelMock);
            parserMock.withArgs(parserConfig).resolves(PARSED_YAML);

            return pipeline.sync().then(() => {
                assert.deepEqual(pipeline.subscribedScmUrlsWithActions, []);
            });
        });

        it('gets job config from the given sha if passed in', () => {
            const sha = 'shafromoldevent';
            // deep clone PARSED_YAML
            const YAML_FROM_SHA = JSON.parse(JSON.stringify(PARSED_YAML));

            YAML_FROM_SHA.jobs.publish[0].commands = [
                {
                    name: 'old-step',
                    command: 'echo old step from a specific sha'
                }
            ];
            scmMock.getFile.withArgs(sinon.match({ ref: sha })).resolves('yamlcontentfromsha');
            parserConfig.yaml = 'yamlcontentfromsha';
            parserMock.withArgs(parserConfig).resolves(YAML_FROM_SHA);
            publishMock.permutations[0].commands = YAML_FROM_SHA.jobs.publish[0].commands;
            jobs = [];
            mainMock.sha = sha;
            mainModelMock.sha = sha;
            publishMock.sha = sha;
            publishModelMock.sha = sha;
            jobFactoryMock.list.resolves(jobs);
            jobFactoryMock.create.withArgs(mainMock).resolves(mainModelMock);
            jobFactoryMock.create.withArgs(publishMock).resolves(publishModelMock);

            return pipeline.sync(sha).then(() => {
                assert.calledWith(scmMock.getFile, sinon.match({ ref: sha }));
                assert.calledTwice(jobFactoryMock.create);
                assert.calledWith(jobFactoryMock.create, publishMock);
            });
        });

        it('stores annotations to pipeline', () => {
            jobs = [];
            jobFactoryMock.list.resolves(jobs);
            jobFactoryMock.create.withArgs(publishMock).resolves(publishMock);
            jobFactoryMock.create.withArgs(mainMock).resolves(mainMock);
            buildClusterFactoryMock.list.resolves(sdBuildClusters);

            return pipeline.sync().then(() => {
                assert.deepEqual(pipeline.annotations, {
                    'beta.screwdriver.cd/executor': 'screwdriver-executor-vm',
                    'screwdriver.cd/chainPR': true,
                    'screwdriver.cd/buildCluster': 'sd1'
                });
            });
        });

        it('store annotations with buildCluster to pipeline', () => {
            const configMock = { ...PASSED_YAML_WITH_BUILDCLUSTER };

            parserMock.withArgs(parserConfig).resolves(configMock);

            jobs = [];
            jobFactoryMock.list.resolves(jobs);
            jobFactoryMock.create.withArgs(publishMock).resolves(publishMock);
            jobFactoryMock.create.withArgs(mainMock).resolves(mainMock);
            buildClusterFactoryMock.list.resolves(sdBuildClusters);

            return pipeline.sync().then(() => {
                assert.deepEqual(pipeline.annotations, {
                    'beta.screwdriver.cd/executor': 'screwdriver-executor-vm',
                    'screwdriver.cd/chainPR': true,
                    'screwdriver.cd/buildCluster': 'sd1'
                });
            });
        });

        it('keep annotations with buildCluster to pipeline', () => {
            jobs = [];
            jobFactoryMock.list.resolves(jobs);
            jobFactoryMock.create.withArgs(publishMock).resolves(publishMock);
            jobFactoryMock.create.withArgs(mainMock).resolves(mainMock);
            buildClusterFactoryMock.list.resolves(sdBuildClusters);

            pipeline.annotations = { 'screwdriver.cd/buildCluster': 'sd1' };

            return pipeline.sync().then(() => {
                assert.deepEqual(pipeline.annotations, {
                    'beta.screwdriver.cd/executor': 'screwdriver-executor-vm',
                    'screwdriver.cd/chainPR': true,
                    'screwdriver.cd/buildCluster': 'sd1'
                });
            });
        });

        it('initialize buildCluster when it has invalid config implicitly', () => {
            jobs = [];
            jobFactoryMock.list.resolves(jobs);
            jobFactoryMock.create.withArgs(publishMock).resolves(publishMock);
            jobFactoryMock.create.withArgs(mainMock).resolves(mainMock);
            buildClusterFactoryMock.list.resolves(sdBuildClusters);

            pipeline.annotations = { 'screwdriver.cd/buildCluster': 'invalid-cluster' };

            return pipeline.sync().then(() => {
                assert.deepEqual(pipeline.annotations, {
                    'beta.screwdriver.cd/executor': 'screwdriver-executor-vm',
                    'screwdriver.cd/chainPR': true,
                    'screwdriver.cd/buildCluster': 'sd1'
                });
            });
        });

        it('throw error when the buildCluster setting is invalid on yaml', () => {
            const configMock = { ...PASSED_YAML_WITH_BUILDCLUSTER };

            parserMock.withArgs(parserConfig).resolves(configMock);

            jobs = [];
            jobFactoryMock.list.resolves(jobs);
            jobFactoryMock.create.withArgs(publishMock).resolves(publishMock);
            jobFactoryMock.create.withArgs(mainMock).resolves(mainMock);
            buildClusterFactoryMock.list.resolves([]);

            return pipeline
                .sync()
                .then(() => {
                    assert.fail('should not get here');
                })
                .catch(e => {
                    assert.isOk(e);
                    assert.equal(
                        e.message,
                        'Cluster specified in screwdriver.cd/buildCluster sd1 for scmContext github:github.com and group default does not exist.'
                    );
                    assert.notCalled(datastore.update);
                });
        });

        it('stores chainPR to pipeline', () => {
            const configMock = { ...PARSED_YAML };
            const defaultChainPR = false;

            delete parserConfig.buildFactory;

            parserMock.withArgs(parserConfig).resolves(configMock);
            jobs = [];
            jobFactoryMock.list.resolves(jobs);
            jobFactoryMock.create.withArgs(publishMock).resolves(publishMock);
            jobFactoryMock.create.withArgs(mainMock).resolves(mainMock);
            buildClusterFactoryMock.list.resolves(sdBuildClusters);

            return pipeline.sync(null, defaultChainPR).then(() => {
                assert.equal(pipeline.chainPR, true);
            });
        });

        it('stores templateVersionId to pipeline', () => {
            const templateVersionIdMock = 123;
            const configMock = { ...PARSED_YAML, templateVersionId: templateVersionIdMock };

            delete parserConfig.buildFactory;

            parserMock.withArgs(parserConfig).resolves(configMock);
            jobs = [];
            jobFactoryMock.list.resolves(jobs);
            jobFactoryMock.create.withArgs(publishMock).resolves(publishMock);
            jobFactoryMock.create.withArgs(mainMock).resolves(mainMock);
            buildClusterFactoryMock.list.resolves(sdBuildClusters);

            return pipeline.sync(null).then(() => {
                assert.equal(pipeline.templateVersionId, templateVersionIdMock);
            });
        });

        it('removes templateVersionId if not using pipeline template', () => {
            const configMock = { ...PARSED_YAML };

            delete parserConfig.buildFactory;

            parserMock.withArgs(parserConfig).resolves(configMock);
            jobs = [];
            jobFactoryMock.list.resolves(jobs);
            jobFactoryMock.create.withArgs(publishMock).resolves(publishMock);
            jobFactoryMock.create.withArgs(mainMock).resolves(mainMock);
            buildClusterFactoryMock.list.resolves(sdBuildClusters);

            return pipeline.sync(null).then(() => {
                assert.equal(pipeline.templateVersionId, null);
            });
        });

        it('creates new jobs', () => {
            jobs = [];
            jobFactoryMock.list.resolves(jobs);
            jobFactoryMock.create.withArgs(publishMock).resolves(publishMock);
            jobFactoryMock.create.withArgs(mainMock).resolves(mainMock);
            buildClusterFactoryMock.list.resolves(sdBuildClusters);

            return pipeline.sync().then(p => {
                assert.equal(p.id, testId);
                assert.calledWith(scmMock.getFile, {
                    scmUri,
                    scmContext,
                    path: 'screwdriver.yaml',
                    token: 'foo',
                    scmRepo: {
                        branch: 'branch',
                        url: 'https://host/owner/repo/tree/branch',
                        name: 'owner/repo'
                    }
                });
                assert.calledWith(parserMock, parserConfig);
                assert.calledWith(jobFactoryMock.create, publishMock);
                assert.calledWith(jobFactoryMock.create, mainMock);
            });
        });

        it('updates existing jobs that are in the config', () => {
            jobs = [mainModelMock, publishModelMock];
            jobFactoryMock.list.resolves(jobs);
            mainModelMock.update.resolves(mainModelMock);
            publishModelMock.update.resolves(publishModelMock);
            buildClusterFactoryMock.list.resolves(sdBuildClusters);

            return pipeline.sync().then(() => {
                assert.calledOnce(jobs[0].update);
                assert.deepEqual(jobs[0].archived, false);
                assert.deepEqual(jobs[0].permutations, [
                    {
                        commands: [
                            { command: 'npm install', name: 'init' },
                            { command: 'npm test', name: 'test' }
                        ],
                        environment: { NODE_ENV: 'test', NODE_VERSION: '4' },
                        image: 'node:4'
                    },
                    {
                        commands: [
                            { command: 'npm install', name: 'init' },
                            { command: 'npm test', name: 'test' }
                        ],
                        environment: { NODE_ENV: 'test', NODE_VERSION: '5' },
                        image: 'node:5'
                    },
                    {
                        commands: [
                            { command: 'npm install', name: 'init' },
                            { command: 'npm test', name: 'test' }
                        ],
                        environment: { NODE_ENV: 'test', NODE_VERSION: '6' },
                        image: 'node:6'
                    }
                ]);
                assert.calledOnce(jobs[1].update);
                assert.deepEqual(jobs[1].archived, false);
                assert.deepEqual(jobs[1].permutations, [
                    {
                        commands: [
                            { command: 'npm run bump', name: 'bump' },
                            { command: 'npm publish --tag $NODE_TAG', name: 'publish' },
                            { command: 'git push origin --tags', name: 'tag' }
                        ],
                        environment: { NODE_ENV: 'test', NODE_TAG: 'latest' },
                        image: 'node:4'
                    }
                ]);
            });
        });

        it('disable jobs if they are not in the config', () => {
            const disableJobMock = {
                update: sinon.stub(),
                isPR: sinon.stub().returns(false),
                name: 'banana',
                state: 'ENABLED'
            };

            jobs = [mainModelMock, publishModelMock, disableJobMock];
            jobFactoryMock.list.resolves(jobs);
            mainModelMock.update.resolves(mainModelMock);
            publishModelMock.update.resolves(publishModelMock);
            disableJobMock.update.resolves(disableJobMock);
            buildClusterFactoryMock.list.resolves(sdBuildClusters);

            return pipeline.sync().then(() => {
                assert.calledOnce(disableJobMock.update);
                assert.equal(disableJobMock.archived, true);
            });
        });

        it('returns error if something explodes', () => {
            const error = new Error('blah');

            jobFactoryMock.list.rejects(error);

            return pipeline.sync().catch(err => {
                assert.deepEqual(err, error);
            });
        });

        it('syncs child pipeline if there are changes in scmUrls', () => {
            const parsedYaml = hoek.clone(EXTERNAL_PARSED_YAML);
            const childPipelineFooMock = getChildPipelineMock({ ...childPipelineGitHubFooConfig, state: 'INACTIVE' });
            const childPipelineBazMock = getChildPipelineMock({ ...childPipelineGitHubBazConfig, state: 'ACTIVE' });

            parsedYaml.childPipelines = {
                scmUrls: [SCM_URL_GITHUB_FOO, SCM_URL_GITHUB_BAR]
            };

            jobs = [mainJob, publishJob];
            jobFactoryMock.list.resolves(jobs);
            getUserPermissionMocks({ username: 'batman', push: true, admin: true });
            scmMock.getFile.resolves('yamlcontentwithscmurls');
            parserMock.withArgs({ ...parserConfig, ...{ yaml: 'yamlcontentwithscmurls' } }).resolves(parsedYaml);

            pipelineFactoryMock.list
                .withArgs({ params: { configPipelineId: testId } })
                .resolves([childPipelineFooMock, childPipelineBazMock]);

            pipelineFactoryMock.get.withArgs({ scmUri: childPipelineGitHubBarConfig.scmUri }).resolves(null);

            pipeline.childPipelines = {
                scmUrls: [SCM_URL_GITHUB_BAZ]
            };

            return pipeline.sync().then(p => {
                assert.equal(p.id, testId);
                assert.deepEqual(p.childPipelines.scmUrls, [SCM_URL_GITHUB_FOO, SCM_URL_GITHUB_BAR]);
                assert.calledWith(parserMock, { ...parserConfig, ...{ yaml: 'yamlcontentwithscmurls' } });
                assert.calledOnce(pipelineFactoryMock.create);
                assert.calledWith(
                    pipelineFactoryMock.create,
                    sinon.match({
                        admins: pipeline.admins,
                        adminUserIds: pipeline.adminUserIds,
                        configPipelineId: pipeline.id,
                        scmContext: SCM_CONTEXT_GITHUB,
                        scmUri: childPipelineGitHubBarConfig.scmUri
                    })
                );
                assert.calledOnce(childPipelineFooMock.sync);
                assert.equal(childPipelineFooMock.state, 'ACTIVE');
                assert.calledOnce(childPipelineBazMock.deactivate);
                assert.equal(childPipelineBazMock.state, 'INACTIVE');
            });
        });

        [401, 404].forEach(status => {
            it(`syncs an existing child using the next admin after a ${status} error`, async () => {
                const error = new Error('Cannot access child repository');
                const firstPermissions = sinon.stub().resolves({ push: true });

                error.status = status;
                firstPermissions.withArgs(childPipelineGitHubFooConfig.scmUri).rejects(error);
                userFactoryMock.get.withArgs({ username: 'batman', scmContext }).resolves({
                    getPermissions: firstPermissions,
                    unsealToken: sinon.stub().resolves('foo')
                });
                getUserPermissionMocks({ username: 'robin', push: true, admin: true });
                jobs = [mainJob, publishJob];
                jobFactoryMock.list.resolves(jobs);
                scmMock.getFile.resolves('yamlcontentwithscmurls');
                pipelineFactoryMock.list
                    .withArgs({ params: { configPipelineId: testId } })
                    .resolves([childPipelineMock]);

                await pipeline.sync();

                assert.calledWithExactly(firstPermissions, childPipelineGitHubFooConfig.scmUri);
                assert.calledOnce(childPipelineMock.sync);
                assert.notCalled(childPipelineMock.deactivate);
                assert.equal(childPipelineMock.state, 'ACTIVE');
            });
        });

        it('syncs child pipeline if from read-only SCM', () => {
            const parsedYaml = hoek.clone(EXTERNAL_PARSED_YAML);
            const childPipelineFooMock = getChildPipelineMock({ ...childPipelineGitHubFooConfig, state: 'INACTIVE' });
            const childPipelineBazMock = getChildPipelineMock({ ...childPipelineGitHubBazConfig, state: 'ACTIVE' });

            parsedYaml.childPipelines = {
                scmUrls: [SCM_URL_GITLAB_FOO, SCM_URL_GITLAB_BAR]
            };
            jobs = [mainJob, publishJob];
            jobFactoryMock.list.resolves(jobs);
            getUserPermissionMocks({ username: 'batman', push: true, admin: true });
            scmMock.getFile.resolves('yamlcontentwithscmurls');
            parserMock.withArgs({ ...parserConfig, ...{ yaml: 'yamlcontentwithscmurls' } }).resolves(parsedYaml);
            pipelineFactoryMock.list
                .withArgs({ params: { configPipelineId: testId } })
                .resolves([childPipelineFooMock, childPipelineBazMock]);
            pipeline.childPipelines = {
                scmUrls: [SCM_URL_GITHUB_BAZ]
            };
            pipelineFactoryMock.get.withArgs({ scmUri: childPipelineGitLabFooConfig.scmUri }).resolves(null);
            pipelineFactoryMock.get.withArgs({ scmUri: childPipelineGitLabBarConfig.scmUri }).resolves(null);

            return pipeline.sync().then(p => {
                assert.equal(p.id, testId);
                assert.deepEqual(p.childPipelines.scmUrls, [SCM_URL_GITLAB_FOO, SCM_URL_GITLAB_BAR]);
                assert.calledWith(parserMock, { ...parserConfig, ...{ yaml: 'yamlcontentwithscmurls' } });
                assert.calledWith(
                    pipelineFactoryMock.create,
                    sinon.match({
                        admins: pipeline.admins,
                        adminUserIds: pipeline.adminUserIds,
                        configPipelineId: pipeline.id,
                        scmContext: SCM_CONTEXT_GITLAB,
                        scmUri: 'gitLab.com:ownerfoo:main'
                    })
                );
                assert.notCalled(childPipelineFooMock.update);
                assert.equal(childPipelineFooMock.state, 'INACTIVE');
                assert.calledOnce(childPipelineBazMock.deactivate);
                assert.equal(childPipelineBazMock.state, 'INACTIVE');
            });
        });

        it('does not sync if child pipeline not from read-only SCM', () => {
            const parsedYaml = hoek.clone(EXTERNAL_PARSED_YAML);
            const childPipelineFooMock = getChildPipelineMock({ ...childPipelineGitHubFooConfig, state: 'INACTIVE' });
            const childPipelineBazMock = getChildPipelineMock({ ...childPipelineGitHubBazConfig, state: 'ACTIVE' });

            parsedYaml.childPipelines = {
                scmUrls: [SCM_URL_GITLAB_FOO, SCM_URL_GITLAB_BAR]
            };
            jobs = [mainJob, publishJob];
            jobFactoryMock.list.resolves(jobs);
            getUserPermissionMocks({ username: 'batman', push: true, admin: true });
            scmMock.getFile.resolves('yamlcontentwithscmurls');
            parserMock.withArgs({ ...parserConfig, ...{ yaml: 'yamlcontentwithscmurls' } }).resolves(parsedYaml);
            scmMock.getReadOnlyInfo.withArgs({ scmContext: SCM_CONTEXT_GITLAB }).returns({ enabled: false });
            pipelineFactoryMock.list
                .withArgs({ params: { configPipelineId: testId } })
                .resolves([childPipelineFooMock, childPipelineBazMock]);
            pipeline.childPipelines = {
                scmUrls: [SCM_URL_GITHUB_BAZ]
            };

            return pipeline.sync().then(p => {
                assert.equal(p.id, testId);
                assert.deepEqual(p.childPipelines.scmUrls, [SCM_URL_GITLAB_FOO, SCM_URL_GITLAB_BAR]);
                assert.calledWith(parserMock, { ...parserConfig, ...{ yaml: 'yamlcontentwithscmurls' } });
                assert.notCalled(pipelineFactoryMock.create);
                assert.notCalled(childPipelineFooMock.update);
                assert.equal(childPipelineFooMock.state, 'INACTIVE');
                assert.calledOnce(childPipelineBazMock.deactivate);
                assert.equal(childPipelineBazMock.state, 'INACTIVE');
            });
        });

        it('does not sync child pipelines if no admin permissions', () => {
            jobs = [mainJob, publishJob];
            jobFactoryMock.list.resolves(jobs);
            pipelineFactoryMock.get.withArgs({ scmUri: 'foo' }).resolves(childPipelineMock);
            scmMock.getFile.resolves('yamlcontentwithscmurls');

            return pipeline.sync().then(p => {
                assert.equal(p.id, testId);
                assert.calledOnce(pipelineFactoryMock.get);
                assert.notCalled(pipelineFactoryMock.create);
                assert.notCalled(childPipelineMock.sync);
            });
        });

        it('does not update child pipelines if it is being deleted', () => {
            jobs = [mainJob, publishJob];
            jobFactoryMock.list.resolves(jobs);
            getUserPermissionMocks({ username: 'batman', push: true, admin: true });
            pipelineFactoryMock.get.withArgs({ scmUri: 'foo' }).resolves(childPipelineMock);
            scmMock.getFile.resolves('yamlcontentwithscmurls');

            childPipelineMock.state = 'DELETING';

            return pipeline.sync().then(p => {
                assert.equal(p.id, testId);
                assert.notCalled(pipelineFactoryMock.update);
                assert.notCalled(childPipelineMock.sync);
            });
        });

        it('preserves DISABLED state of child pipeline during sync', () => {
            const parsedYaml = hoek.clone(EXTERNAL_PARSED_YAML);
            const childPipelineFooMock = getChildPipelineMock({ ...childPipelineGitHubFooConfig, state: 'DISABLED' });

            parsedYaml.childPipelines = {
                scmUrls: [SCM_URL_GITHUB_FOO]
            };

            jobs = [mainJob, publishJob];
            jobFactoryMock.list.resolves(jobs);
            getUserPermissionMocks({ username: 'batman', push: true, admin: true });
            scmMock.getFile.resolves('yamlcontentwithscmurls');
            parserMock.withArgs({ ...parserConfig, ...{ yaml: 'yamlcontentwithscmurls' } }).resolves(parsedYaml);

            pipelineFactoryMock.list
                .withArgs({ params: { configPipelineId: testId } })
                .resolves([childPipelineFooMock]);

            pipeline.childPipelines = {
                scmUrls: [SCM_URL_GITHUB_FOO]
            };

            return pipeline.sync().then(p => {
                assert.equal(p.id, testId);
                assert.notCalled(childPipelineFooMock.sync);
                assert.calledOnce(childPipelineFooMock.update);
                assert.equal(childPipelineFooMock.state, 'DISABLED');
            });
        });

        it('does not update child pipelines if does not belong to this parent', () => {
            jobs = [mainJob, publishJob];
            jobFactoryMock.list.resolves(jobs);
            getUserPermissionMocks({ username: 'batman', push: true, admin: true });
            childPipelineMock.configPipelineId = 456;
            pipelineFactoryMock.get.resolves(childPipelineMock);
            pipelineFactoryMock.get.withArgs({ scmUri: 'foo' }).resolves(childPipelineMock);
            scmMock.getFile.resolves('yamlcontentwithscmurls');

            return pipeline.sync().then(p => {
                assert.equal(p.id, testId);
                assert.notCalled(pipelineFactoryMock.update);
                assert.notCalled(childPipelineMock.sync);
            });
        });

        it('does not create child pipeline if the pipeline already exists but not associated to this parent', () => {
            const parsedYaml = hoek.clone(EXTERNAL_PARSED_YAML);
            const childPipelineFooMock = getChildPipelineMock({ ...childPipelineGitHubFooConfig, state: 'INACTIVE' });
            const childPipelineBarMock = getChildPipelineMock({
                ...childPipelineGitHubBarConfig,
                configPipelineId: 789
            });

            parsedYaml.childPipelines = {
                scmUrls: [SCM_URL_GITHUB_FOO, SCM_URL_GITHUB_BAR]
            };
            jobs = [mainJob, publishJob];
            jobFactoryMock.list.resolves(jobs);
            scmMock.getFile.resolves('yamlcontentwithscmurls');
            parserMock.withArgs({ ...parserConfig, ...{ yaml: 'yamlcontentwithscmurls' } }).resolves(parsedYaml);
            getUserPermissionMocks({ username: 'batman', push: true, admin: true });
            pipelineFactoryMock.get
                .withArgs({ scmUri: childPipelineGitHubBarConfig.scmUri })
                .resolves(childPipelineBarMock);
            pipeline.childPipelines = {
                scmUrls: [SCM_URL_GITHUB_FOO]
            };
            pipelineFactoryMock.list
                .withArgs({ params: { configPipelineId: testId } })
                .resolves([childPipelineFooMock]);
            buildClusterFactoryMock.list.resolves(sdBuildClusters);

            return pipeline.sync().then(p => {
                assert.equal(p.id, testId);
                assert.notCalled(childPipelineFooMock.update);
                assert.calledOnce(childPipelineFooMock.sync);
                assert.equal(childPipelineFooMock.state, 'ACTIVE');
                assert.notCalled(childPipelineBarMock.update);
                assert.notCalled(childPipelineBarMock.sync);
                assert.notCalled(pipelineFactoryMock.create);
            });
        });

        it('does not deactivate child pipelines if no admin permissions', () => {
            jobs = [mainJob, publishJob];
            jobFactoryMock.list.resolves(jobs);
            pipelineFactoryMock.get.resolves(null);
            scmMock.getFile.resolves('yamlcontentwithscmurls');
            scmMock.getReadOnlyInfo.withArgs({ scmContext: SCM_CONTEXT_GITLAB }).returns({ enabled: false });
            childPipelineMock.configPipelineId = 789;
            pipelineFactoryMock.get.resolves(childPipelineMock);
            pipeline.childPipelines = {
                scmUrls: [SCM_URL_GITHUB_BAR, SCM_URL_GITLAB_BAZ]
            };
            buildClusterFactoryMock.list.resolves(sdBuildClusters);

            return pipeline.sync().then(p => {
                assert.equal(p.id, testId);
                assert.notCalled(pipelineFactoryMock.create);
                assert.notCalled(childPipelineMock.update);
            });
        });

        it('deactivates child pipeline if scmUrls is removed from new yaml', () => {
            jobs = [mainJob, publishJob];
            jobFactoryMock.list.resolves(jobs);
            getUserPermissionMocks({ username: 'batman', push: true, admin: true });
            const childPipelineBarMock = getChildPipelineMock({ ...childPipelineGitHubBarConfig, state: 'ACTIVE' });

            pipelineFactoryMock.list
                .withArgs({ params: { configPipelineId: testId } })
                .resolves([childPipelineBarMock]);
            pipeline.childPipelines = {
                scmUrls: [SCM_URL_GITHUB_BAR]
            };
            buildClusterFactoryMock.list.resolves(sdBuildClusters);

            return pipeline.sync().then(p => {
                assert.equal(p.id, testId);
                assert.equal(p.childPipelines, null);
                assert.calledOnce(childPipelineBarMock.deactivate);
                assert.equal(childPipelineBarMock.state, 'INACTIVE');
            });
        });

        it('deactivates child pipeline if scmUrls is read-only SCM and removed from new yaml', () => {
            jobs = [mainJob, publishJob];
            jobFactoryMock.list.resolves(jobs);
            getUserPermissionMocks({ username: 'batman', push: true, admin: true });

            const childPipelineBazMock = getChildPipelineMock({ ...childPipelineGitLabBazConfig, state: 'ACTIVE' });

            pipelineFactoryMock.list
                .withArgs({ params: { configPipelineId: testId } })
                .resolves([childPipelineBazMock]);

            pipeline.childPipelines = {
                scmUrls: [SCM_URL_GITLAB_BAZ]
            };
            buildClusterFactoryMock.list.resolves(sdBuildClusters);

            return pipeline.sync().then(p => {
                assert.equal(p.id, testId);
                assert.equal(p.childPipelines, null);
                assert.calledOnce(childPipelineBazMock.deactivate);
                assert.equal(childPipelineBazMock.state, 'INACTIVE');
            });
        });

        it('reactivates child pipeline if scmUrls is added back (previously removed) in the new yaml', () => {
            const parsedYaml = hoek.clone(EXTERNAL_PARSED_YAML);
            const childPipelineFooMock = getChildPipelineMock({ ...childPipelineGitHubFooConfig, state: 'INACTIVE' });

            jobs = [mainJob, publishJob];
            jobFactoryMock.list.resolves(jobs);
            getUserPermissionMocks({ username: 'batman', push: true, admin: true });
            parsedYaml.childPipelines = {
                scmUrls: [SCM_URL_GITHUB_FOO]
            };
            scmMock.getFile.resolves('yamlcontentwithscmurls');
            parserMock.withArgs({ ...parserConfig, ...{ yaml: 'yamlcontentwithscmurls' } }).resolves(parsedYaml);
            pipelineFactoryMock.list
                .withArgs({ params: { configPipelineId: testId } })
                .resolves([childPipelineFooMock]);
            buildClusterFactoryMock.list.resolves(sdBuildClusters);

            return pipeline.sync().then(p => {
                assert.equal(p.id, testId);
                assert.deepEqual(p.childPipelines.scmUrls, [SCM_URL_GITHUB_FOO]);
                assert.calledOnce(childPipelineFooMock.sync);
                assert.equal(childPipelineFooMock.state, 'ACTIVE');
            });
        });

        it('reactivates child pipeline if scmUrls is read-only SCM and added back (previously removed) in the new yaml', () => {
            const parsedYaml = hoek.clone(EXTERNAL_PARSED_YAML);
            const childPipelineGitLabFooMock = getChildPipelineMock({
                ...childPipelineGitLabFooConfig,
                state: 'INACTIVE'
            });

            jobs = [mainJob, publishJob];
            jobFactoryMock.list.resolves(jobs);
            getUserPermissionMocks({ username: 'batman', push: true, admin: true });
            parsedYaml.childPipelines = {
                scmUrls: [SCM_URL_GITLAB_FOO]
            };
            scmMock.getFile.resolves('yamlcontentwithscmurls');
            parserMock.withArgs({ ...parserConfig, ...{ yaml: 'yamlcontentwithscmurls' } }).resolves(parsedYaml);
            pipelineFactoryMock.list
                .withArgs({ params: { configPipelineId: testId } })
                .resolves([childPipelineGitLabFooMock]);
            buildClusterFactoryMock.list.resolves(sdBuildClusters);

            return pipeline.sync().then(p => {
                assert.equal(p.id, testId);
                assert.deepEqual(p.childPipelines.scmUrls, [SCM_URL_GITLAB_FOO]);
                assert.equal(childPipelineGitLabFooMock.state, 'ACTIVE');
                assert.calledOnce(childPipelineGitLabFooMock.sync);
            });
        });

        it('syncs child pipelines for a GHEC-style parent context when the child scmUrl host is github.com', () => {
            const parsedYaml = hoek.clone(EXTERNAL_PARSED_YAML);
            const ghecBuildClusters = sdBuildClusters.map(cluster => ({ ...cluster, scmContext: SCM_CONTEXT_GHEC }));
            const validationError = new Error('"value" is required');

            validationError.name = 'ValidationError';

            jobs = [mainJob, publishJob];
            jobFactoryMock.list.resolves(jobs);
            getUserPermissionMocks({ username: 'batman', push: true, admin: true }, SCM_CONTEXT_GHEC);
            getUserPermissionMocks({ username: 'robin', push: true }, SCM_CONTEXT_GHEC);
            parsedYaml.childPipelines = {
                scmUrls: [SCM_URL_GITHUB_FOO]
            };
            scmMock.getFile.resolves('yamlcontentwithscmurls');
            parserMock.withArgs({ ...parserConfig, ...{ yaml: 'yamlcontentwithscmurls' } }).resolves(parsedYaml);
            pipelineFactoryMock.list.withArgs({ params: { configPipelineId: testId } }).resolves([]);
            pipelineFactoryMock.get.withArgs({ scmUri: childPipelineGitHubFooConfig.scmUri }).resolves(null);
            buildClusterFactoryMock.list.resolves(ghecBuildClusters);

            pipeline.scmContext = SCM_CONTEXT_GHEC;
            scmMock.getScmContext.withArgs({ hostname: 'github.com' }).returns(validationError);
            scmMock.getReadOnlyInfo.withArgs({ scmContext: SCM_CONTEXT_GHEC }).returns({ enabled: false });

            return pipeline.sync().then(p => {
                assert.equal(p.id, testId);
                assert.deepEqual(p.childPipelines.scmUrls, [SCM_URL_GITHUB_FOO]);
                assert.calledWith(
                    pipelineFactoryMock.scm.parseUrl,
                    sinon.match({
                        scmContext: SCM_CONTEXT_GHEC,
                        checkoutUrl: SCM_URL_GITHUB_FOO
                    })
                );
                assert.calledOnce(pipelineFactoryMock.create);
                assert.calledWith(
                    pipelineFactoryMock.create,
                    sinon.match({
                        admins: pipeline.admins,
                        adminUserIds: pipeline.adminUserIds,
                        configPipelineId: pipeline.id,
                        scmContext: SCM_CONTEXT_GHEC,
                        scmUri: childPipelineGitHubFooConfig.scmUri
                    })
                );
            });
        });

        it('resolves a GHEC child URL with the next admin token when the first admin cannot access it', async () => {
            const notFoundError = new Error('Cannot find repository');
            const batman = {
                unsealToken: sinon.stub().resolves('batman-token'),
                getPermissions: sinon.stub()
            };
            const robin = {
                unsealToken: sinon.stub().resolves('robin-token'),
                getPermissions: sinon.stub().resolves({ admin: true })
            };
            const validationError = new Error('"value" is required');

            notFoundError.statusCode = 404;
            validationError.name = 'ValidationError';
            pipeline.admins = { batman: true, robin: true };
            pipeline.scmContext = SCM_CONTEXT_GHEC;
            Object.defineProperty(pipeline, 'token', { value: Promise.resolve('parent-token') });
            userFactoryMock.get.withArgs({ username: 'batman', scmContext: SCM_CONTEXT_GHEC }).resolves(batman);
            userFactoryMock.get.withArgs({ username: 'robin', scmContext: SCM_CONTEXT_GHEC }).resolves(robin);
            scmMock.getScmContext.withArgs({ hostname: 'github.com' }).returns(validationError);
            scmMock.getReadOnlyInfo.withArgs({ scmContext: SCM_CONTEXT_GHEC }).returns({ enabled: false });
            pipelineFactoryMock.scm.parseUrl
                .withArgs(sinon.match({ checkoutUrl: SCM_URL_GITHUB_FOO, token: 'batman-token' }))
                .rejects(notFoundError);
            pipelineFactoryMock.scm.parseUrl
                .withArgs(sinon.match({ checkoutUrl: SCM_URL_GITHUB_FOO, token: 'robin-token' }))
                .resolves(childPipelineGitHubFooConfig.scmUri);
            pipelineFactoryMock.list.withArgs({ params: { configPipelineId: testId } }).resolves([]);
            pipelineFactoryMock.get.withArgs({ scmUri: childPipelineGitHubFooConfig.scmUri }).resolves(null);
            pipelineFactoryMock.create.resolves({ id: 98765, sync: sinon.stub().resolves() });

            await pipeline._syncChildPipelines([SCM_URL_GITHUB_FOO]);

            assert.calledWithExactly(robin.getPermissions, childPipelineGitHubFooConfig.scmUri);
            assert.equal(robin.getPermissions.callCount, 2);
            assert.notCalled(batman.getPermissions);
            assert.calledOnceWithExactly(scmMock.decorateUrl, {
                scmUri: childPipelineGitHubFooConfig.scmUri,
                scmContext: SCM_CONTEXT_GHEC,
                token: 'robin-token'
            });
            assert.calledOnce(pipelineFactoryMock.create);
            assert.equal(pipelineFactoryMock.scm.parseUrl.callCount, 4);
        });

        it('skips child pipelines for a GHEC-style parent context when the scmUrl cannot be parsed by the parent context', () => {
            const parsedYaml = hoek.clone(EXTERNAL_PARSED_YAML);
            const ghecBuildClusters = sdBuildClusters.map(cluster => ({ ...cluster, scmContext: SCM_CONTEXT_GHEC }));
            const validationError = new Error('"value" is required');

            validationError.name = 'ValidationError';

            jobs = [mainJob, publishJob];
            jobFactoryMock.list.resolves(jobs);
            getUserPermissionMocks({ username: 'batman', push: true, admin: true }, SCM_CONTEXT_GHEC);
            getUserPermissionMocks({ username: 'robin', push: true }, SCM_CONTEXT_GHEC);
            parsedYaml.childPipelines = {
                scmUrls: [SCM_URL_GITHUB_FOO]
            };
            scmMock.getFile.resolves('yamlcontentwithscmurls');
            parserMock.withArgs({ ...parserConfig, ...{ yaml: 'yamlcontentwithscmurls' } }).resolves(parsedYaml);
            pipelineFactoryMock.list.withArgs({ params: { configPipelineId: testId } }).resolves([]);
            buildClusterFactoryMock.list.resolves(ghecBuildClusters);

            pipeline.scmContext = SCM_CONTEXT_GHEC;
            scmMock.getScmContext.withArgs({ hostname: 'github.com' }).returns(validationError);
            scmMock.getReadOnlyInfo.withArgs({ scmContext: SCM_CONTEXT_GHEC }).returns({ enabled: false });
            pipelineFactoryMock.scm.parseUrl
                .withArgs(
                    sinon.match({
                        scmContext: SCM_CONTEXT_GHEC,
                        checkoutUrl: SCM_URL_GITHUB_FOO
                    })
                )
                .rejects(new Error('This checkoutUrl is not supported for your current login host.'));

            return pipeline.sync().then(p => {
                assert.equal(p.id, testId);
                assert.deepEqual(p.childPipelines.scmUrls, [SCM_URL_GITHUB_FOO]);
                assert.calledWith(
                    pipelineFactoryMock.scm.parseUrl,
                    sinon.match({
                        scmContext: SCM_CONTEXT_GHEC,
                        checkoutUrl: SCM_URL_GITHUB_FOO
                    })
                );
                assert.notCalled(pipelineFactoryMock.create);
            });
        });

        it('re-points an existing old-SCM child to a GHEC parent context when the corrected scmUrl repo name matches', () => {
            const parsedYaml = hoek.clone(EXTERNAL_PARSED_YAML);
            const ghecBuildClusters = sdBuildClusters.map(cluster => ({ ...cluster, scmContext: SCM_CONTEXT_GHEC }));
            const validationError = new Error('"value" is required');

            validationError.name = 'ValidationError';

            // existing child still on the old SCM (GitLab), same repo name as the corrected url
            const childPipelineFooMock = getChildPipelineMock({ ...childPipelineGitLabFooConfig, state: 'ACTIVE' });

            jobs = [mainJob, publishJob];
            jobFactoryMock.list.resolves(jobs);
            getUserPermissionMocks({ username: 'batman', push: true, admin: true }, SCM_CONTEXT_GHEC);
            getUserPermissionMocks({ username: 'robin', push: true }, SCM_CONTEXT_GHEC);
            parsedYaml.childPipelines = {
                scmUrls: [SCM_URL_GITHUB_FOO]
            };
            scmMock.getFile.resolves('yamlcontentwithscmurls');
            parserMock.withArgs({ ...parserConfig, ...{ yaml: 'yamlcontentwithscmurls' } }).resolves(parsedYaml);
            pipelineFactoryMock.list
                .withArgs({ params: { configPipelineId: testId } })
                .resolves([childPipelineFooMock]);
            pipelineFactoryMock.get.withArgs({ scmUri: childPipelineGitHubFooConfig.scmUri }).resolves(null);
            buildClusterFactoryMock.list.resolves(ghecBuildClusters);

            pipeline.scmContext = SCM_CONTEXT_GHEC;
            pipeline.childPipelines = { scmUrls: [SCM_URL_GITLAB_FOO] };
            scmMock.getScmContext.withArgs({ hostname: 'github.com' }).returns(validationError);
            scmMock.getReadOnlyInfo.withArgs({ scmContext: SCM_CONTEXT_GHEC }).returns({ enabled: false });

            return pipeline.sync().then(p => {
                assert.equal(p.id, testId);
                // existing child re-pointed, not duplicated
                assert.notCalled(pipelineFactoryMock.create);
                assert.calledOnce(childPipelineFooMock.sync);
                assert.notCalled(childPipelineFooMock.update);
                assert.equal(childPipelineFooMock.scmContext, SCM_CONTEXT_GHEC);
                assert.equal(childPipelineFooMock.scmUri, childPipelineGitHubFooConfig.scmUri);
                assert.equal(childPipelineFooMock.state, 'ACTIVE');
            });
        });

        it('preserves DISABLED state when re-pointing an old-SCM child to a GHEC parent context', () => {
            const parsedYaml = hoek.clone(EXTERNAL_PARSED_YAML);
            const ghecBuildClusters = sdBuildClusters.map(cluster => ({ ...cluster, scmContext: SCM_CONTEXT_GHEC }));
            const validationError = new Error('"value" is required');

            validationError.name = 'ValidationError';

            const childPipelineFooMock = getChildPipelineMock({ ...childPipelineGitLabFooConfig, state: 'DISABLED' });

            jobs = [mainJob, publishJob];
            jobFactoryMock.list.resolves(jobs);
            getUserPermissionMocks({ username: 'batman', push: true, admin: true }, SCM_CONTEXT_GHEC);
            getUserPermissionMocks({ username: 'robin', push: true }, SCM_CONTEXT_GHEC);
            parsedYaml.childPipelines = {
                scmUrls: [SCM_URL_GITHUB_FOO]
            };
            scmMock.getFile.resolves('yamlcontentwithscmurls');
            parserMock.withArgs({ ...parserConfig, ...{ yaml: 'yamlcontentwithscmurls' } }).resolves(parsedYaml);
            pipelineFactoryMock.list
                .withArgs({ params: { configPipelineId: testId } })
                .resolves([childPipelineFooMock]);
            pipelineFactoryMock.get.withArgs({ scmUri: childPipelineGitHubFooConfig.scmUri }).resolves(null);
            buildClusterFactoryMock.list.resolves(ghecBuildClusters);

            pipeline.scmContext = SCM_CONTEXT_GHEC;
            pipeline.childPipelines = { scmUrls: [SCM_URL_GITLAB_FOO] };
            scmMock.getScmContext.withArgs({ hostname: 'github.com' }).returns(validationError);
            scmMock.getReadOnlyInfo.withArgs({ scmContext: SCM_CONTEXT_GHEC }).returns({ enabled: false });

            return pipeline.sync().then(p => {
                assert.equal(p.id, testId);
                assert.notCalled(pipelineFactoryMock.create);
                assert.notCalled(childPipelineFooMock.sync);
                assert.calledOnce(childPipelineFooMock.update);
                assert.equal(childPipelineFooMock.scmContext, SCM_CONTEXT_GHEC);
                assert.equal(childPipelineFooMock.state, 'DISABLED');
            });
        });

        it('deactivates an old-SCM child and creates a new one when the corrected scmUrl repo name does not match', () => {
            const parsedYaml = hoek.clone(EXTERNAL_PARSED_YAML);
            const ghecBuildClusters = sdBuildClusters.map(cluster => ({ ...cluster, scmContext: SCM_CONTEXT_GHEC }));
            const validationError = new Error('"value" is required');

            validationError.name = 'ValidationError';

            // existing child name owner/bar does not match the corrected url owner/foo
            const childPipelineBarMock = getChildPipelineMock({ ...childPipelineGitLabBarConfig, state: 'ACTIVE' });

            jobs = [mainJob, publishJob];
            jobFactoryMock.list.resolves(jobs);
            getUserPermissionMocks({ username: 'batman', push: true, admin: true }, SCM_CONTEXT_GHEC);
            getUserPermissionMocks({ username: 'robin', push: true }, SCM_CONTEXT_GHEC);
            parsedYaml.childPipelines = {
                scmUrls: [SCM_URL_GITHUB_FOO]
            };
            scmMock.getFile.resolves('yamlcontentwithscmurls');
            parserMock.withArgs({ ...parserConfig, ...{ yaml: 'yamlcontentwithscmurls' } }).resolves(parsedYaml);
            pipelineFactoryMock.list
                .withArgs({ params: { configPipelineId: testId } })
                .resolves([childPipelineBarMock]);
            pipelineFactoryMock.get.withArgs({ scmUri: childPipelineGitHubFooConfig.scmUri }).resolves(null);
            buildClusterFactoryMock.list.resolves(ghecBuildClusters);

            pipeline.scmContext = SCM_CONTEXT_GHEC;
            pipeline.childPipelines = { scmUrls: [SCM_URL_GITLAB_BAR] };
            scmMock.getScmContext.withArgs({ hostname: 'github.com' }).returns(validationError);
            scmMock.getReadOnlyInfo.withArgs({ scmContext: SCM_CONTEXT_GHEC }).returns({ enabled: false });

            return pipeline.sync().then(p => {
                assert.equal(p.id, testId);
                // no repo-name match: the unmatched old child is deactivated, a new GHEC child created
                assert.calledOnce(pipelineFactoryMock.create);
                assert.calledWith(
                    pipelineFactoryMock.create,
                    sinon.match({
                        scmContext: SCM_CONTEXT_GHEC,
                        scmUri: childPipelineGitHubFooConfig.scmUri
                    })
                );
                assert.calledOnce(childPipelineBarMock.deactivate);
                assert.equal(childPipelineBarMock.state, 'INACTIVE');
            });
        });

        it('does not orphan other children when one scmUrl fails to resolve during reconciliation', () => {
            const parsedYaml = hoek.clone(EXTERNAL_PARSED_YAML);
            const ghecBuildClusters = sdBuildClusters.map(cluster => ({ ...cluster, scmContext: SCM_CONTEXT_GHEC }));
            const validationError = new Error('"value" is required');

            validationError.name = 'ValidationError';

            // old child with a repo name matching neither corrected url -> must still be deactivated
            const childPipelineBazMock = getChildPipelineMock({ ...childPipelineGitLabBazConfig, state: 'ACTIVE' });

            jobs = [mainJob, publishJob];
            jobFactoryMock.list.resolves(jobs);
            getUserPermissionMocks({ username: 'batman', push: true, admin: true }, SCM_CONTEXT_GHEC);
            getUserPermissionMocks({ username: 'robin', push: true }, SCM_CONTEXT_GHEC);
            parsedYaml.childPipelines = {
                scmUrls: [SCM_URL_GITHUB_FOO, SCM_URL_GITHUB_BAR]
            };
            scmMock.getFile.resolves('yamlcontentwithscmurls');
            parserMock.withArgs({ ...parserConfig, ...{ yaml: 'yamlcontentwithscmurls' } }).resolves(parsedYaml);
            pipelineFactoryMock.list
                .withArgs({ params: { configPipelineId: testId } })
                .resolves([childPipelineBazMock]);
            pipelineFactoryMock.get.withArgs({ scmUri: childPipelineGitHubBarConfig.scmUri }).resolves(null);
            buildClusterFactoryMock.list.resolves(ghecBuildClusters);

            pipeline.scmContext = SCM_CONTEXT_GHEC;
            pipeline.childPipelines = { scmUrls: [SCM_URL_GITLAB_BAZ] };
            scmMock.getScmContext.withArgs({ hostname: 'github.com' }).returns(validationError);
            scmMock.getReadOnlyInfo.withArgs({ scmContext: SCM_CONTEXT_GHEC }).returns({ enabled: false });
            // the first url fails to decorate inside reconciliation; the second must still be processed
            scmMock.decorateUrl
                .withArgs(sinon.match({ scmUri: childPipelineGitHubFooConfig.scmUri }))
                .rejects(new Error('repo no longer exists'));

            return pipeline.sync().then(p => {
                assert.equal(p.id, testId);
                // BAR still created despite FOO failing earlier in the loop
                assert.calledOnce(pipelineFactoryMock.create);
                assert.calledWith(
                    pipelineFactoryMock.create,
                    sinon.match({
                        scmContext: SCM_CONTEXT_GHEC,
                        scmUri: childPipelineGitHubBarConfig.scmUri
                    })
                );
                // removed old-SCM child still deactivated, not orphaned
                assert.calledOnce(childPipelineBazMock.deactivate);
                assert.equal(childPipelineBazMock.state, 'INACTIVE');
            });
        });

        it('deactivates an eligible child instead of orphaning it when its only corrected scmUrl fails to resolve', () => {
            const parsedYaml = hoek.clone(EXTERNAL_PARSED_YAML);
            const ghecBuildClusters = sdBuildClusters.map(cluster => ({ ...cluster, scmContext: SCM_CONTEXT_GHEC }));
            const validationError = new Error('"value" is required');

            validationError.name = 'ValidationError';

            // would have migrated to the corrected url, but resolution fails -> must be deactivated, not orphaned
            const childPipelineFooMock = getChildPipelineMock({ ...childPipelineGitLabFooConfig, state: 'ACTIVE' });

            jobs = [mainJob, publishJob];
            jobFactoryMock.list.resolves(jobs);
            getUserPermissionMocks({ username: 'batman', push: true, admin: true }, SCM_CONTEXT_GHEC);
            getUserPermissionMocks({ username: 'robin', push: true }, SCM_CONTEXT_GHEC);
            parsedYaml.childPipelines = {
                scmUrls: [SCM_URL_GITHUB_FOO]
            };
            scmMock.getFile.resolves('yamlcontentwithscmurls');
            parserMock.withArgs({ ...parserConfig, ...{ yaml: 'yamlcontentwithscmurls' } }).resolves(parsedYaml);
            pipelineFactoryMock.list
                .withArgs({ params: { configPipelineId: testId } })
                .resolves([childPipelineFooMock]);
            pipelineFactoryMock.get.withArgs({ scmUri: childPipelineGitHubFooConfig.scmUri }).resolves(null);
            buildClusterFactoryMock.list.resolves(ghecBuildClusters);

            pipeline.scmContext = SCM_CONTEXT_GHEC;
            pipeline.childPipelines = { scmUrls: [SCM_URL_GITLAB_FOO] };
            scmMock.getScmContext.withArgs({ hostname: 'github.com' }).returns(validationError);
            scmMock.getReadOnlyInfo.withArgs({ scmContext: SCM_CONTEXT_GHEC }).returns({ enabled: false });
            scmMock.decorateUrl
                .withArgs(sinon.match({ scmUri: childPipelineGitHubFooConfig.scmUri }))
                .rejects(new Error('repo no longer exists'));

            return pipeline.sync().then(p => {
                assert.equal(p.id, testId);
                assert.notCalled(pipelineFactoryMock.create);
                assert.calledOnce(childPipelineFooMock.deactivate);
                assert.equal(childPipelineFooMock.state, 'INACTIVE');
            });
        });

        it('does not sync child pipelines if the YAML has errors', () => {
            scmMock.getFile.resolves('yamlcontentwithscmurls');
            parserMock
                .withArgs({ ...parserConfig, ...{ yaml: 'yamlcontentwithscmurls' } })
                .resolves(PARSED_YAML_WITH_ERRORS);
            jobs = [mainJob];
            jobFactoryMock.list.resolves(jobs);
            getUserPermissionMocks({ username: 'batman', push: true, admin: true });
            childPipelineMock.configPipelineId = 456;
            pipelineFactoryMock.get.resolves(childPipelineMock);
            pipeline.childPipelines = EXTERNAL_PARSED_YAML.childPipelines;

            return pipeline.sync().then(p => {
                assert.equal(p.id, testId);
                assert.deepEqual(p.childPipelines, EXTERNAL_PARSED_YAML.childPipelines);
                assert.notCalled(childPipelineMock.sync);
                assert.notCalled(childPipelineMock.update);
            });
        });

        it('refuses to sync onto an established pipeline when the config is missing', () => {
            sinon.spy(pipeline, 'update');
            pipeline.workflowGraph = { nodes: [{ name: 'existing' }], edges: [] };
            scmMock.getFile.resolves('');
            parserMock.withArgs({ ...parserConfig, ...{ yaml: '' } }).resolves({ ...PARSED_YAML_WITH_ERRORS });
            // mainJob is active (archived: false) - this pipeline is established.
            jobs = [mainJob];
            jobFactoryMock.list.resolves(jobs);

            return pipeline
                .sync()
                .then(() => assert.fail('sync should have rejected'))
                .catch(err => {
                    assert.match(err.message, /refusing to sync, config is missing/);
                    assert.equal(err.code, 'CONFIG_SYNC_REFUSED');
                    // nothing about the established pipeline was touched
                    assert.notCalled(mainJob.update);
                    assert.notCalled(jobFactoryMock.create);
                    assert.notCalled(pipeline.update);
                    assert.deepEqual(pipeline.workflowGraph, { nodes: [{ name: 'existing' }], edges: [] });
                });
        });

        it('does not touch an established pipeline when the parser fails for a non-config reason', () => {
            const parserErr = new Error('datastore timeout');

            sinon.spy(pipeline, 'update');
            pipeline.workflowGraph = { nodes: [{ name: 'existing' }], edges: [] };
            scmMock.getFile.resolves('yamlcontentwithscmurls');
            // e.g. a template lookup hitting the datastore: the parser rethrows instead of
            // returning a fallback config, so there is nothing to persist over the real jobs
            parserMock.withArgs({ ...parserConfig, ...{ yaml: 'yamlcontentwithscmurls' } }).rejects(parserErr);
            jobs = [mainJob];
            jobFactoryMock.list.resolves(jobs);

            return pipeline
                .sync()
                .then(() => assert.fail('sync should have rejected'))
                .catch(err => {
                    assert.equal(err, parserErr);
                    assert.notCalled(mainJob.update);
                    assert.notCalled(jobFactoryMock.create);
                    assert.notCalled(pipeline.update);
                    assert.deepEqual(pipeline.workflowGraph, { nodes: [{ name: 'existing' }], edges: [] });
                });
        });

        it('syncs the fallback config onto an established pipeline when the yaml is invalid', () => {
            scmMock.getFile.resolves('yamlcontentwithscmurls');
            parserMock
                .withArgs({ ...parserConfig, ...{ yaml: 'yamlcontentwithscmurls' } })
                .resolves({ ...PARSED_YAML_WITH_ERRORS });
            // mainJob is active, but invalid yaml is a user error, not a missing config
            jobs = [mainJob];
            jobFactoryMock.list.resolves(jobs);

            return pipeline.sync().then(p => {
                assert.equal(p.id, testId);
                assert.calledOnce(mainJob.update);
                assert.deepEqual(
                    pipeline.workflowGraph.nodes.map(n => n.name),
                    ['~pr', '~commit', 'main']
                );
            });
        });

        it('still creates the fallback job for a brand-new pipeline with no jobs yet', () => {
            const fallbackJobMock = {
                id: 5001,
                name: 'main',
                archived: false,
                isPR: sinon.stub().returns(false),
                update: sinon.stub().resolves()
            };

            scmMock.getFile.resolves('yamlcontentwithscmurls');
            parserMock
                .withArgs({ ...parserConfig, ...{ yaml: 'yamlcontentwithscmurls' } })
                .resolves(PARSED_YAML_WITH_ERRORS);
            jobs = [];
            jobFactoryMock.list.resolves(jobs);
            jobFactoryMock.create.resolves(fallbackJobMock);

            return pipeline.sync().then(p => {
                assert.equal(p.id, testId);
                assert.calledWithMatch(jobFactoryMock.create, sinon.match({ pipelineId: testId, name: 'main' }));
                assert.deepEqual(
                    pipeline.workflowGraph.nodes.map(n => n.name),
                    ['~pr', '~commit', 'main']
                );
            });
        });

        it('does not sync if the pipeline is being deleted', () => {
            pipeline.state = 'DELETING';

            return pipeline
                .sync()
                .then(() => {
                    assert.fail('should not get here');
                })
                .catch(err => {
                    assert.isOk(err);
                    assert.equal(err.message, 'This pipeline is being deleted.');
                });
        });

        it('migrates child pipelines from another SCM to parent pipeline SCM', () => {
            const parsedYaml = hoek.clone(EXTERNAL_PARSED_YAML);
            const childPipelineFooMock = getChildPipelineMock({ ...childPipelineGitLabFooConfig, state: 'ACTIVE' });
            const childPipelineBarMock = getChildPipelineMock({ ...childPipelineGitLabBarConfig, state: 'ACTIVE' });
            const childPipelineBazMock = getChildPipelineMock({ ...childPipelineGitLabBazConfig, state: 'INACTIVE' });

            parsedYaml.childPipelines = {
                scmUrls: [SCM_URL_GITHUB_FOO, SCM_URL_GITHUB_BAR, SCM_URL_GITHUB_BAZ]
            };
            jobs = [mainJob, publishJob];
            jobFactoryMock.list.resolves(jobs);
            getUserPermissionMocks({ username: 'batman', push: true, admin: true });
            scmMock.getFile.resolves('yamlcontentwithscmurls');
            parserMock.withArgs({ ...parserConfig, ...{ yaml: 'yamlcontentwithscmurls' } }).resolves(parsedYaml);
            scmMock.getReadOnlyInfo.withArgs({ scmContext: SCM_CONTEXT_GITLAB }).returns({ enabled: false });
            pipelineFactoryMock.list
                .withArgs({ params: { configPipelineId: testId } })
                .resolves([childPipelineFooMock, childPipelineBarMock, childPipelineBazMock]);
            pipeline.childPipelines = {
                scmUrls: [SCM_URL_GITLAB_FOO, SCM_URL_GITLAB_BAR]
            };
            pipelineFactoryMock.get.withArgs({ scmUri: childPipelineGitHubFooConfig.scmUri }).resolves(null);
            pipelineFactoryMock.get.withArgs({ scmUri: childPipelineGitHubBarConfig.scmUri }).resolves(null);
            pipelineFactoryMock.get.withArgs({ scmUri: childPipelineGitHubBazConfig.scmUri }).resolves(null);
            buildClusterFactoryMock.list.resolves(sdBuildClusters);

            return pipeline.sync().then(p => {
                assert.equal(p.id, testId);
                assert.deepEqual(p.childPipelines.scmUrls, [
                    SCM_URL_GITHUB_FOO,
                    SCM_URL_GITHUB_BAR,
                    SCM_URL_GITHUB_BAZ
                ]);
                assert.calledWith(parserMock, { ...parserConfig, ...{ yaml: 'yamlcontentwithscmurls' } });
                assert.notCalled(pipelineFactoryMock.create);
                assert.calledOnce(childPipelineFooMock.sync);
                assert.equal(childPipelineFooMock.state, 'ACTIVE');
                assert.calledOnce(childPipelineBarMock.sync);
                assert.equal(childPipelineBarMock.state, 'ACTIVE');
                assert.calledOnce(childPipelineBazMock.sync);
                assert.equal(childPipelineBazMock.state, 'ACTIVE');
            });
        });

        it('should create a new child pipeline when a child pipeline from another SCM is unavailable to migrate to parent pipeline SCM', () => {
            const parsedYaml = hoek.clone(EXTERNAL_PARSED_YAML);
            const childPipelineBarMock = getChildPipelineMock({ ...childPipelineGitLabBarConfig, state: 'ACTIVE' });
            const childPipelineBazMock = getChildPipelineMock({ ...childPipelineGitLabBazConfig, state: 'INACTIVE' });

            parsedYaml.childPipelines = {
                scmUrls: [SCM_URL_GITHUB_FOO, SCM_URL_GITHUB_BAR, SCM_URL_GITHUB_BAZ]
            };
            jobs = [mainJob, publishJob];
            jobFactoryMock.list.resolves(jobs);
            getUserPermissionMocks({ username: 'batman', push: true, admin: true });
            scmMock.getFile.resolves('yamlcontentwithscmurls');
            parserMock.withArgs({ ...parserConfig, ...{ yaml: 'yamlcontentwithscmurls' } }).resolves(parsedYaml);
            scmMock.getReadOnlyInfo.withArgs({ scmContext: SCM_CONTEXT_GITLAB }).returns({ enabled: false });
            pipelineFactoryMock.list
                .withArgs({ params: { configPipelineId: testId } })
                .resolves([childPipelineBarMock, childPipelineBazMock]);
            pipeline.childPipelines = {
                scmUrls: [SCM_URL_GITLAB_BAR]
            };
            pipelineFactoryMock.get.withArgs({ scmUri: childPipelineGitHubFooConfig.scmUri }).resolves(null);
            pipelineFactoryMock.get.withArgs({ scmUri: childPipelineGitHubBarConfig.scmUri }).resolves(null);
            pipelineFactoryMock.get.withArgs({ scmUri: childPipelineGitHubBazConfig.scmUri }).resolves(null);
            buildClusterFactoryMock.list.resolves(sdBuildClusters);

            return pipeline.sync().then(p => {
                assert.equal(p.id, testId);
                assert.deepEqual(p.childPipelines.scmUrls, [
                    SCM_URL_GITHUB_FOO,
                    SCM_URL_GITHUB_BAR,
                    SCM_URL_GITHUB_BAZ
                ]);
                assert.calledWith(parserMock, { ...parserConfig, ...{ yaml: 'yamlcontentwithscmurls' } });
                assert.calledOnce(pipelineFactoryMock.create);
                assert.calledWith(
                    pipelineFactoryMock.create,
                    sinon.match({
                        admins: pipeline.admins,
                        adminUserIds: pipeline.adminUserIds,
                        configPipelineId: pipeline.id,
                        scmContext: SCM_CONTEXT_GITHUB,
                        scmUri: childPipelineGitHubFooConfig.scmUri
                    })
                );
                assert.calledOnce(childPipelineBarMock.sync);
                assert.equal(childPipelineBarMock.state, 'ACTIVE');
                assert.calledOnce(childPipelineBazMock.sync);
                assert.equal(childPipelineBazMock.state, 'ACTIVE');
            });
        });
    });

    describe('syncPR', () => {
        let prJob;
        let parserConfig;
        const expectedGetFile = {
            path: 'screwdriver.yaml',
            ref: 'pulls/1/merge',
            scmUri,
            scmContext,
            token: 'foo',
            scmRepo: {
                branch: 'branch',
                url: 'https://host/owner/repo/tree/branch',
                name: 'owner/repo'
            }
        };

        beforeEach(() => {
            parserConfig = {
                yaml: SCM_CONTEXT_GITHUB,
                templateFactory: templateFactoryMock,
                buildClusterFactory: buildClusterFactoryMock,
                pipelineTemplateVersionFactory: pipelineTemplateVersionFactoryMock,
                pipelineTemplateTagFactory: pipelineTemplateTagFactoryMock,
                pipelineTemplateFactory: pipelineTemplateFactoryMock,
                notificationsValidationErr: true,
                maxTotalMergeKeys: 10000
            };
            datastore.update.resolves(null);
            scmMock.getFile.resolves(SCM_CONTEXT_GITHUB);
            scmMock.getPrInfo.resolves({ ref: 'pulls/1/merge', baseBranch: 'branch' });
            scmMock.getReadOnlyInfo
                .withArgs({ scmContext: SCM_CONTEXT_GITLAB })
                .returns({ enabled: true, username: 'sd-buildbot', accessToken: 'tokenRO' });
            parserMock.withArgs(parserConfig).resolves(PARSED_YAML);
            getUserPermissionMocks({ username: 'batman', push: true });
            getUserPermissionMocks({ username: 'robin', push: true });
            pipeline.admins = { batman: true, robin: true };
            prJob = {
                update: sinon.stub().resolves(null),
                isPR: sinon.stub().returns(true),
                name: 'PR-1:main',
                state: 'ENABLED',
                archived: false,
                parsePRJobName: sinon.stub().returns('main')
            };
        });

        afterEach(() => {
            prJob.update.reset();
        });

        it('update PR config', () => {
            jobFactoryMock.list.resolves([mainJob]); // pipeline jobs
            jobFactoryMock.getPullRequestJobsForPipelineSync.resolves([prJob]); // pull request jobs

            scmMock.getOpenedPRs.resolves([{ name: 'PR-1', ref: 'abc' }]);

            return pipeline.syncPR(1).then(() => {
                assert.calledWith(scmMock.getFile, expectedGetFile);
                assert.called(prJob.update);
                assert.deepEqual(prJob.permutations, PARSED_YAML.jobs.main);
                assert.isFalse(prJob.archived);
            });
        });

        it('unarchives its archived PR jobs even when the PR is missing from the open PR list', () => {
            prJob.archived = true;
            jobFactoryMock.list.resolves([mainJob]); // pipeline jobs
            jobFactoryMock.getPullRequestJobsForPipelineSync.resolves([prJob]); // pull request jobs
            scmMock.getOpenedPRs.resolves([]);

            return pipeline.syncPR(1).then(() => {
                assert.notCalled(jobFactoryMock.create);
                assert.called(prJob.update);
                assert.isFalse(prJob.archived);
            });
        });

        it('loads only its own PR jobs, archived ones included', async () => {
            const archivedJob = { name: 'PR-1:main', archived: true };
            const otherCaseJob = { name: 'pr-1:main', archived: false };
            const searchConfig = {
                params: { pipelineId: testId },
                search: { field: 'name', keyword: 'PR-1:%' },
                sortBy: 'id',
                sort: 'ascending'
            };

            jobFactoryMock.list.withArgs(searchConfig).resolves([archivedJob, otherCaseJob]);

            const prJobs = await pipeline._getPRJobs(1);

            assert.deepEqual(prJobs, [archivedJob]);
            assert.calledWith(jobFactoryMock.list, searchConfig);
            assert.notCalled(jobFactoryMock.getPullRequestJobsForPipelineSync);
        });

        it('update PR config with PR stage', () => {
            parserMock.withArgs(parserConfig).resolves(PARSED_YAML_WITH_STAGES);
            const mainModelMock = {
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 1,
                name: 'main',
                state: 'ENABLED',
                sha: DEFAULT_COMMIT_SHA
            };
            const publishModelMock = {
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 2,
                name: 'publish',
                state: 'ENABLED',
                sha: DEFAULT_COMMIT_SHA
            };
            const setupModelMock = {
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 5,
                name: 'stage@canary:setup',
                state: 'ENABLED',
                sha: DEFAULT_COMMIT_SHA
            };
            const teardownModelMock = {
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 6,
                name: 'stage@canary:teardown',
                state: 'ENABLED',
                sha: DEFAULT_COMMIT_SHA
            };
            const aModelMock = {
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 3,
                name: 'A',
                state: 'ENABLED',
                sha: DEFAULT_COMMIT_SHA
            };
            const bModelMock = {
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 4,
                name: 'B',
                state: 'ENABLED',
                sha: DEFAULT_COMMIT_SHA
            };
            const setupModelMock2 = {
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 7,
                name: 'stage@deploy:setup',
                state: 'ENABLED',
                sha: DEFAULT_COMMIT_SHA
            };
            const teardownModelMock2 = {
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 8,
                name: 'stage@deploy:teardown',
                state: 'ENABLED',
                sha: DEFAULT_COMMIT_SHA
            };
            const pipelineJobs = [
                mainModelMock,
                publishModelMock,
                aModelMock,
                bModelMock,
                setupModelMock,
                teardownModelMock,
                setupModelMock2,
                teardownModelMock2
            ];
            const mainPRMock = {
                name: 'PR-1:main'
            };
            const setupPRMock = {
                name: 'PR-1:stage@canary:setup'
            };
            const teardownPRMock = {
                name: 'PR-1:stage@canary:teardown'
            };

            jobFactoryMock.list.resolves(pipelineJobs); // pipeline jobs
            jobFactoryMock.getPullRequestJobsForPipelineSync.resolves([]); // no pull request jobs

            jobFactoryMock.create
                .withArgs(
                    sinon.match({
                        pipelineId: testId,
                        name: 'PR-1:main'
                    })
                )
                .resolves(mainPRMock);
            jobFactoryMock.create
                .withArgs(
                    sinon.match({
                        pipelineId: testId,
                        name: 'PR-1:stage@canary:setup'
                    })
                )
                .resolves(setupPRMock);
            jobFactoryMock.create
                .withArgs(
                    sinon.match({
                        pipelineId: testId,
                        name: 'PR-1:stage@canary:teardown'
                    })
                )
                .resolves(teardownPRMock);

            scmMock.getOpenedPRs.resolves([{ name: 'PR-1', ref: 'abc' }]);

            return pipeline.syncPR(1).then(() => {
                assert.calledWith(scmMock.getFile, expectedGetFile);
                assert.calledThrice(jobFactoryMock.create);
                assert.calledWith(jobFactoryMock.create, sinon.match({ name: 'PR-1:main' }));
                assert.calledWith(jobFactoryMock.create, sinon.match({ name: 'PR-1:stage@canary:setup' }));
                assert.calledWith(jobFactoryMock.create, sinon.match({ name: 'PR-1:stage@canary:teardown' }));
                assert.calledOnce(stageFactoryMock.create);
                assert.calledWith(stageFactoryMock.create, sinon.match({ name: 'PR-1:canary', pipelineId: testId }));
            });
        });

        it('update PR config with PR stage with chainPR', () => {
            pipeline.chainPR = true;

            parserMock.withArgs(parserConfig).resolves(PARSED_YAML_WITH_STAGES);
            const mainModelMock = {
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 1,
                name: 'main',
                state: 'ENABLED',
                sha: DEFAULT_COMMIT_SHA
            };
            const publishModelMock = {
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 2,
                name: 'publish',
                state: 'ENABLED',
                sha: DEFAULT_COMMIT_SHA
            };
            const setupModelMock = {
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 5,
                name: 'stage@canary:setup',
                state: 'ENABLED',
                sha: DEFAULT_COMMIT_SHA
            };
            const teardownModelMock = {
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 6,
                name: 'stage@canary:teardown',
                state: 'ENABLED',
                sha: DEFAULT_COMMIT_SHA
            };
            const aModelMock = {
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 3,
                name: 'A',
                state: 'ENABLED',
                sha: DEFAULT_COMMIT_SHA
            };
            const bModelMock = {
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 4,
                name: 'B',
                state: 'ENABLED',
                sha: DEFAULT_COMMIT_SHA
            };
            const setupModelMock2 = {
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 7,
                name: 'stage@deploy:setup',
                state: 'ENABLED',
                sha: DEFAULT_COMMIT_SHA
            };
            const teardownModelMock2 = {
                isPR: sinon.stub().returns(false),
                update: sinon.stub(),
                id: 8,
                name: 'stage@deploy:teardown',
                state: 'ENABLED',
                sha: DEFAULT_COMMIT_SHA
            };
            const pipelineJobs = [
                mainModelMock,
                publishModelMock,
                aModelMock,
                bModelMock,
                setupModelMock,
                teardownModelMock,
                setupModelMock2,
                teardownModelMock2
            ];
            const mainPRMock = {
                name: 'PR-1:main'
            };
            const publishPRMock = {
                name: 'PR-1:publish'
            };
            const setupPRMock = {
                name: 'PR-1:stage@canary:setup'
            };
            const teardownPRMock = {
                name: 'PR-1:stage@canary:teardown'
            };

            jobFactoryMock.list.resolves(pipelineJobs); // pipeline jobs
            jobFactoryMock.getPullRequestJobsForPipelineSync.resolves([]); // no pull request jobs

            jobFactoryMock.create
                .withArgs(
                    sinon.match({
                        pipelineId: testId,
                        name: 'PR-1:main'
                    })
                )
                .resolves(mainPRMock);
            jobFactoryMock.create
                .withArgs(
                    sinon.match({
                        pipelineId: testId,
                        name: 'PR-1:publish'
                    })
                )
                .resolves(publishPRMock);
            jobFactoryMock.create
                .withArgs(
                    sinon.match({
                        pipelineId: testId,
                        name: 'PR-1:stage@canary:setup'
                    })
                )
                .resolves(setupPRMock);
            jobFactoryMock.create
                .withArgs(
                    sinon.match({
                        pipelineId: testId,
                        name: 'PR-1:stage@canary:teardown'
                    })
                )
                .resolves(teardownPRMock);

            scmMock.getOpenedPRs.resolves([{ name: 'PR-1', ref: 'abc' }]);

            return pipeline.syncPR(1).then(() => {
                assert.calledWith(scmMock.getFile, expectedGetFile);
                assert.callCount(jobFactoryMock.create, 4);
                assert.calledWith(jobFactoryMock.create, sinon.match({ name: 'PR-1:main' }));
                assert.calledWith(jobFactoryMock.create, sinon.match({ name: 'PR-1:publish' }));
                assert.calledWith(jobFactoryMock.create, sinon.match({ name: 'PR-1:stage@canary:setup' }));
                assert.calledWith(jobFactoryMock.create, sinon.match({ name: 'PR-1:stage@canary:teardown' }));
                assert.calledOnce(stageFactoryMock.create);
                assert.calledWith(stageFactoryMock.create, sinon.match({ name: 'PR-1:canary', pipelineId: testId }));
            });
        });

        it('update PR config for multiple PR jobs and create missing PR jobs', () => {
            const clonedYAML = JSON.parse(JSON.stringify(PARSED_YAML_PR));

            jobFactoryMock.list.resolves([mainJob, publishJob, testJob]); // pipeline jobs
            jobFactoryMock.getPullRequestJobsForPipelineSync.resolves([prJob]); // pull request jobs

            scmMock.getOpenedPRs.resolves([{ name: 'PR-1', ref: 'abc' }]);
            parserMock.withArgs(parserConfig).resolves(clonedYAML);

            return pipeline.syncPR(1).then(() => {
                assert.calledWith(scmMock.getFile, expectedGetFile);
                assert.calledOnce(prJob.update);
                assert.calledTwice(jobFactoryMock.create);
                assert.calledWith(jobFactoryMock.create.firstCall, {
                    name: 'PR-1:test',
                    permutations: [
                        {
                            commands: [{ command: 'npm test', name: 'test' }],
                            image: 'node:10',
                            requires: ['~pr'],
                            templateId: 5,
                            description: 'test job'
                        }
                    ],
                    pipelineId: testId,
                    prParentJobId: 100,
                    templateId: 5,
                    description: 'test job'
                });
                assert.calledWith(
                    jobFactoryMock.create.secondCall,
                    sinon.match({
                        pipelineId: testId,
                        name: 'PR-1:new_pr_job'
                    })
                );
                assert.deepEqual(prJob.permutations, clonedYAML.jobs.main);
                assert.isFalse(prJob.archived);
            });
        });

        it('archives outdated PR job', () => {
            const secondPRJob = {
                update: sinon.stub().resolves(null),
                isPR: sinon.stub().returns(true),
                name: 'PR-1:publish',
                state: 'ENABLED',
                archived: false,
                parsePRJobName: sinon.stub().returns('publish')
            };

            jobFactoryMock.list.resolves([mainJob, publishJob]); // pipeline jobs
            jobFactoryMock.getPullRequestJobsForPipelineSync.resolves([prJob, secondPRJob]); // pull request jobs

            scmMock.getOpenedPRs.resolves([{ name: 'PR-1', ref: 'abc' }]);
            parserMock.withArgs(parserConfig).resolves(PARSED_YAML_PR);

            return pipeline.syncPR(1).then(() => {
                assert.calledWith(scmMock.getFile, {
                    path: 'screwdriver.yaml',
                    ref: 'pulls/1/merge',
                    scmUri,
                    scmContext,
                    token: 'foo',
                    scmRepo: {
                        branch: 'branch',
                        url: 'https://host/owner/repo/tree/branch',
                        name: 'owner/repo'
                    }
                });
                assert.calledOnce(prJob.update);
                assert.calledOnce(secondPRJob.update);
                assert.calledWith(
                    jobFactoryMock.create,
                    sinon.match({
                        pipelineId: testId,
                        name: 'PR-1:new_pr_job'
                    })
                );
                assert.deepEqual(prJob.permutations, PARSED_YAML_PR.jobs.main);
                assert.isFalse(prJob.archived);
                assert.isTrue(secondPRJob.archived);
            });
        });

        it('returns error if fails to get configuration', () => {
            const error = new Error('pipelineId:123: Failed to fetch screwdriver.yaml.');

            scmMock.getFile.rejects(error);
            jobFactoryMock.list.resolves([]);

            return pipeline.syncPR(1).catch(err => {
                assert.equal(err.message, error.message);
            });
        });

        it('returns error if fails to get PR job', () => {
            const error = new Error('fails to get job');

            jobFactoryMock.list.rejects(error);

            return pipeline.syncPR(1).catch(err => {
                assert.deepEqual(err, error);
            });
        });

        it('updates PR config, but it can not override chainPR flag', () => {
            pipeline.chainPR = true;
            const clonedYAML = JSON.parse(JSON.stringify(NON_CHAINPR_PARSED_YAML));

            jobFactoryMock.list.resolves([mainJob, publishJob, testJob]); // pipeline jobs
            jobFactoryMock.getPullRequestJobsForPipelineSync.resolves([prJob]); // pull request jobs

            scmMock.getOpenedPRs.resolves([{ name: 'PR-1', ref: 'abc' }]);
            parserMock.withArgs(parserConfig).resolves(clonedYAML);

            return pipeline.syncPR(1).then(() => {
                assert.calledWith(scmMock.getFile, {
                    path: 'screwdriver.yaml',
                    ref: 'pulls/1/merge',
                    scmUri,
                    scmContext,
                    token: 'foo',
                    scmRepo: {
                        branch: 'branch',
                        url: 'https://host/owner/repo/tree/branch',
                        name: 'owner/repo'
                    }
                });
                assert.calledOnce(prJob.update);
                assert.callCount(jobFactoryMock.create, 3);
                assert.calledWith(jobFactoryMock.create.firstCall, {
                    name: 'PR-1:test',
                    permutations: [
                        {
                            commands: [{ command: 'npm test', name: 'test' }],
                            image: 'node:10',
                            requires: ['~pr'],
                            templateId: 5,
                            description: 'test job'
                        }
                    ],
                    pipelineId: testId,
                    prParentJobId: 100,
                    templateId: 5,
                    description: 'test job'
                });
                assert.calledWith(
                    jobFactoryMock.create.secondCall,
                    sinon.match({
                        name: 'PR-1:new_pr_job',
                        permutations: [
                            {
                                commands: [{ command: 'npm install test', name: 'install' }],
                                image: 'node:8',
                                requires: ['~pr']
                            }
                        ],
                        pipelineId: testId
                    })
                );
                assert.calledWith(
                    jobFactoryMock.create.thirdCall,
                    sinon.match({
                        name: 'PR-1:publish',
                        permutations: [
                            {
                                commands: [{ command: 'npm publish --tag $NODE_TAG', name: 'publish' }],
                                environment: { NODE_ENV: 'test', NODE_TAG: 'latest' },
                                image: 'node:4',
                                requires: ['main']
                            }
                        ],
                        pipelineId: testId,
                        prParentJobId: 99999
                    })
                );
                assert.deepEqual(prJob.permutations, clonedYAML.jobs.main);
                assert.isFalse(prJob.archived);
            });
        });

        it('updates PR config, and it creates PR job which requires specific branch for PR', () => {
            const prJobs = [
                {
                    update: sinon.stub().resolves(null),
                    isPR: sinon.stub().returns(true),
                    parsePRJobName: sinon.stub().returns('main'),
                    name: 'PR-1:main',
                    state: 'ENABLED',
                    archived: false
                },
                {
                    update: sinon.stub().resolves(null),
                    isPR: sinon.stub().returns(true),
                    parsePRJobName: sinon.stub().returns('test'),
                    name: 'PR-1:test',
                    state: 'ENABLED',
                    archived: false
                },
                {
                    update: sinon.stub().resolves(null),
                    isPR: sinon.stub().returns(true),
                    parsePRJobName: sinon.stub().returns('new_pr_job'),
                    name: 'PR-1:new_pr_job',
                    state: 'ENABLED',
                    archived: false
                }
            ];
            const clonedYAML = JSON.parse(JSON.stringify(PARSED_YAML_PR));

            jobFactoryMock.list.resolves([mainJob, publishJob, testJob]); // pipeline jobs
            jobFactoryMock.getPullRequestJobsForPipelineSync.resolves(prJobs); // pull request jobs

            scmMock.getOpenedPRs.resolves([{ name: 'PR-1', ref: 'abc' }]);
            scmMock.getPrInfo.resolves({ ref: 'pulls/1/merge', baseBranch: 'testBranch' });
            parserMock.withArgs(parserConfig).resolves(clonedYAML);

            return pipeline.syncPR(1).then(() => {
                assert.calledWith(scmMock.getFile, {
                    path: 'screwdriver.yaml',
                    ref: 'pulls/1/merge',
                    scmUri,
                    scmContext,
                    token: 'foo',
                    scmRepo: {
                        branch: 'branch',
                        url: 'https://host/owner/repo/tree/branch',
                        name: 'owner/repo'
                    }
                });
                assert.calledOnce(prJobs[0].update);
                assert.calledOnce(prJobs[1].update);
                assert.calledOnce(prJobs[2].update);
                assert.calledOnce(jobFactoryMock.create);
                assert.calledWith(
                    jobFactoryMock.create,
                    sinon.match({
                        name: 'PR-1:pr_specific_branch',
                        permutations: [
                            {
                                commands: [{ command: 'npm install test', name: 'install' }],
                                image: 'node:8',
                                requires: ['~pr:testBranch']
                            }
                        ],
                        pipelineId: testId
                    })
                );
            });
        });

        it("updates PR config, and it doesn't create duplicated PR jobs", () => {
            const prJobs = [
                {
                    update: sinon.stub().resolves(null),
                    isPR: sinon.stub().returns(true),
                    parsePRJobName: sinon.stub().returns('main'),
                    name: 'PR-1:main',
                    state: 'ENABLED',
                    archived: false
                },
                {
                    update: sinon.stub().resolves(null),
                    isPR: sinon.stub().returns(true),
                    parsePRJobName: sinon.stub().returns('new_pr_job'),
                    name: 'PR-1:new_pr_job',
                    state: 'ENABLED',
                    archived: false
                },
                {
                    update: sinon.stub().resolves(null),
                    isPR: sinon.stub().returns(true),
                    parsePRJobName: sinon.stub().returns('pr_specific_branch'),
                    name: 'PR-1:pr_specific_branch',
                    state: 'ENABLED',
                    archived: false
                }
            ];
            const clonedYAML = JSON.parse(JSON.stringify(PARSED_YAML_PR));

            clonedYAML.jobs.test[0].requires = ['~pr', '~pr:testBranch'];

            jobFactoryMock.list.resolves([mainJob, publishJob]); // pipeline jobs
            jobFactoryMock.getPullRequestJobsForPipelineSync.resolves(prJobs); // pull request jobs

            scmMock.getOpenedPRs.resolves([{ name: 'PR-1', ref: 'abc' }]);

            parserMock.withArgs(parserConfig).resolves(clonedYAML);

            return pipeline.syncPR(1).then(() => {
                assert.calledWith(scmMock.getFile, {
                    path: 'screwdriver.yaml',
                    ref: 'pulls/1/merge',
                    scmUri,
                    scmContext,
                    token: 'foo',
                    scmRepo: {
                        branch: 'branch',
                        url: 'https://host/owner/repo/tree/branch',
                        name: 'owner/repo'
                    }
                });
                assert.calledOnce(prJobs[0].update);
                assert.calledOnce(prJobs[1].update);
                assert.calledOnce(prJobs[2].update);
                // PR-1:test is triggered by ~pr and ~pr:testBranch, but it should be created just once
                assert.calledOnce(jobFactoryMock.create);
                assert.calledWith(jobFactoryMock.create, {
                    name: 'PR-1:test',
                    permutations: [
                        {
                            commands: [{ command: 'npm test', name: 'test' }],
                            image: 'node:10',
                            requires: ['~pr', '~pr:testBranch'],
                            templateId: 5,
                            description: 'test job'
                        }
                    ],
                    pipelineId: testId,
                    templateId: 5,
                    description: 'test job'
                });
            });
        });

        it('does not syncPR if the pipeline is being deleted', () => {
            pipeline.state = 'DELETING';

            return pipeline
                .syncPR()
                .then(() => {
                    assert.fail('should not get here');
                })
                .catch(err => {
                    assert.isOk(err);
                    assert.equal(err.message, 'This pipeline is being deleted.');
                });
        });
    });

    describe('syncPRs', () => {
        let prJob;
        let parserConfig;

        beforeEach(() => {
            parserConfig = {
                yaml: SCM_CONTEXT_GITHUB,
                templateFactory: templateFactoryMock,
                buildClusterFactory: buildClusterFactoryMock,
                pipelineTemplateVersionFactory: pipelineTemplateVersionFactoryMock,
                pipelineTemplateTagFactory: pipelineTemplateTagFactoryMock,
                pipelineTemplateFactory: pipelineTemplateFactoryMock,
                notificationsValidationErr: true,
                maxTotalMergeKeys: 10000
            };
            datastore.update.resolves(null);
            scmMock.getFile.resolves(SCM_CONTEXT_GITHUB);
            scmMock.getReadOnlyInfo
                .withArgs({ scmContext: SCM_CONTEXT_GITLAB })
                .returns({ enabled: true, username: 'sd-buildbot', accessToken: 'tokenRO' });
            parserMock.withArgs(parserConfig).resolves(PARSED_YAML_WITH_PRJOB);
            scmMock.getPrInfo.resolves({ ref: 'pulls/1/merge', baseBranch: 'branch' });
            getUserPermissionMocks({ username: 'batman', push: true });
            getUserPermissionMocks({ username: 'robin', push: true });
            pipeline.admins = { batman: true, robin: true };
            prJob = {
                update: sinon.stub().resolves(null),
                isPR: sinon.stub().returns(true),
                parsePRJobName: sinon.stub().returns('PR-1'),
                name: 'PR-1:main',
                state: 'ENABLED',
                archived: false
            };

            jobFactoryMock.getPullRequestJobsForPipelineSync.resolves([prJob]); // pull request jobs
            jobFactoryMock.list.resolves([mainJob, publishJob]); // pipeline jobs
        });

        it('archive PR job if it is closed', () => {
            scmMock.getOpenedPRs.resolves([]);

            return pipeline.syncPRs().then(() => {
                assert.equal(prJob.archived, true);
            });
        });

        it('create PR job if it is opened and not in the existing jobs', () => {
            prJob.archived = true;
            const prJob2 = {
                pipelineId: testId,
                name: 'PR-2:main',
                permutations: PARSED_YAML.jobs.main
            };

            scmMock.getOpenedPRs.resolves([{ name: 'PR-2', ref: 'abc' }]);
            jobFactoryMock.create.resolves(prJob2);

            return pipeline.syncPRs().then(() => {
                assert.calledOnce(jobFactoryMock.create);
                assert.calledWith(jobFactoryMock.create, {
                    permutations: PARSED_YAML.jobs.main,
                    pipelineId: testId,
                    name: 'PR-2:main',
                    prParentJobId: 99998,
                    templateId: null,
                    description: null
                });
            });
        });

        it('unarchive PR job if it was previously archived and chainPR is false', () => {
            pipeline.chainPR = false;
            prJob.archived = true;
            scmMock.getOpenedPRs.resolves([{ name: 'PR-1', ref: 'abc' }]);

            return pipeline.syncPRs().then(() => {
                assert.calledOnce(prJob.update);
                assert.equal(prJob.archived, false);
            });
        });

        it('does nothing if it PR is not archived', () => {
            scmMock.getOpenedPRs.resolves([{ name: 'PR-1', ref: 'abc' }]);

            return pipeline.syncPRs().then(() => {
                assert.notCalled(jobFactoryMock.create);
            });
        });

        it('syncs at most 10 pull requests at a time', async () => {
            // PR-1 (prJob) is not in the list, so it is closed and should be archived
            const openedPRs = Array.from({ length: 25 }, (_, i) => ({ name: `PR-${i + 2}`, ref: 'abc' }));
            let inFlight = 0;
            let maxInFlight = 0;
            const expectedPrNums = openedPRs.map(openedPR => openedPR.name.slice(3));

            scmMock.getOpenedPRs.resolves(openedPRs);
            sinon.stub(pipeline, 'syncPR').callsFake(async () => {
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                await new Promise(resolve => {
                    setImmediate(resolve);
                });
                inFlight -= 1;
            });

            await pipeline.syncPRs();

            assert.equal(maxInFlight, 10);
            assert.deepEqual(pipeline.syncPR.args.flat(), expectedPrNums);
            assert.equal(prJob.archived, true);
        });

        it('does not archive closed PR jobs if syncing an open pull request fails', async () => {
            const testError = new Error('secondary rate limit');

            scmMock.getOpenedPRs.resolves([
                { name: 'PR-2', ref: 'abc' },
                { name: 'PR-3', ref: 'abc' }
            ]);
            const syncPRStub = sinon.stub(pipeline, 'syncPR');

            syncPRStub.withArgs('2').resolves(null);
            syncPRStub.withArgs('3').rejects(testError);

            try {
                await pipeline.syncPRs();
                assert.fail('should not get here');
            } catch (err) {
                assert.equal(err, testError);
            }

            assert.equal(prJob.archived, false);
            assert.notCalled(prJob.update);
        });

        it('does not syncPRs if pipeline is being deleted', () => {
            pipeline.state = 'DELETING';

            return pipeline
                .syncPRs()
                .then(() => {
                    assert.fail('should not get here');
                })
                .catch(err => {
                    assert.isOk(err);
                    assert.equal(err.message, 'This pipeline is being deleted.');
                });
        });
    });

    describe('_hasAdminPermission', () => {
        let firstPermissions;
        let secondPermissions;

        beforeEach(() => {
            pipeline.admins = { batman: true, robin: true };
            firstPermissions = sinon.stub().resolves({ admin: false });
            secondPermissions = sinon.stub().resolves({ admin: true });
            userFactoryMock.get.withArgs({ username: 'batman', scmContext }).resolves({
                getPermissions: firstPermissions
            });
            userFactoryMock.get.withArgs({ username: 'robin', scmContext }).resolves({
                getPermissions: secondPermissions
            });
        });

        [401, 404].forEach(status => {
            it(`checks the next admin after a ${status} error`, async () => {
                const error = new Error('Cannot access repository');

                error.status = status;
                firstPermissions.rejects(error);

                assert.isTrue(await pipeline._hasAdminPermission(scmUri));
                assert.calledOnceWithExactly(firstPermissions, scmUri);
                assert.calledOnceWithExactly(secondPermissions, scmUri);
                assert.callOrder(firstPermissions, secondPermissions);
            });

            it(`returns false when all admins receive ${status} errors`, async () => {
                const error = new Error('Cannot access repository');

                error.status = status;
                firstPermissions.rejects(error);
                secondPermissions.rejects(error);

                assert.isFalse(await pipeline._hasAdminPermission(scmUri));
                assert.calledOnce(secondPermissions);
            });
        });

        it('stops checking after finding an admin', async () => {
            firstPermissions.resolves({ admin: true });

            assert.isTrue(await pipeline._hasAdminPermission(scmUri));
            assert.notCalled(secondPermissions);
        });

        it('checks the next user when the first user has no admin permission', async () => {
            assert.isTrue(await pipeline._hasAdminPermission(scmUri));
            assert.calledOnce(secondPermissions);
        });

        it('returns false when no user has admin permission', async () => {
            secondPermissions.resolves({ admin: false });

            assert.isFalse(await pipeline._hasAdminPermission(scmUri));
        });

        it('returns false when there are no admins', async () => {
            pipeline.admins = {};

            assert.isFalse(await pipeline._hasAdminPermission(scmUri));
            assert.notCalled(userFactoryMock.get);
        });

        [403, 429, 500, undefined].forEach(status => {
            it(`propagates an error with status ${status}`, async () => {
                const error = new Error('Failed to get permissions');

                error.status = status;
                firstPermissions.rejects(error);

                try {
                    await pipeline._hasAdminPermission(scmUri);
                    assert.fail('Expected the permission error to propagate');
                } catch (err) {
                    assert.strictEqual(err, error);
                }
                assert.notCalled(secondPermissions);
            });
        });
    });

    describe('child pipeline reconciliation', () => {
        it('uses the child repository admin token when an earlier parent admin cannot access the repository', async () => {
            const childPipeline = getChildPipelineMock({ ...childPipelineGitHubFooConfig, state: 'ACTIVE' });
            const notFoundError = new Error('Cannot find repository');
            const batman = {
                unsealToken: sinon.stub().resolves('batman-token'),
                getPermissions: sinon.stub()
            };
            const robin = {
                unsealToken: sinon.stub().resolves('robin-token'),
                getPermissions: sinon.stub().resolves({ admin: true })
            };

            notFoundError.statusCode = 404;
            pipeline.admins = { batman: true, robin: true };
            userFactoryMock.get.withArgs({ username: 'batman', scmContext }).resolves(batman);
            userFactoryMock.get.withArgs({ username: 'robin', scmContext }).resolves(robin);
            pipelineFactoryMock.scm.parseUrl.resetBehavior();
            pipelineFactoryMock.scm.parseUrl.onCall(0).rejects(notFoundError);
            pipelineFactoryMock.scm.parseUrl.onCall(1).resolves(childPipelineGitHubFooConfig.scmUri);

            const syncPromises = await pipeline._createOrUpdateOrMigrateChildPipelines(
                scmContext,
                [SCM_URL_GITHUB_FOO],
                [childPipeline],
                [],
                { [scmContext]: 'parent-token' },
                { admins: pipeline.admins, adminUserIds, configPipelineId: testId }
            );

            await Promise.all(syncPromises);

            assert.deepEqual(pipelineFactoryMock.scm.parseUrl.getCall(0).args[0], {
                scmContext,
                checkoutUrl: SCM_URL_GITHUB_FOO,
                token: 'batman-token'
            });
            assert.deepEqual(pipelineFactoryMock.scm.parseUrl.getCall(1).args[0], {
                scmContext,
                checkoutUrl: SCM_URL_GITHUB_FOO,
                token: 'robin-token'
            });
            assert.calledOnceWithExactly(robin.getPermissions, childPipelineGitHubFooConfig.scmUri);
            assert.calledOnceWithExactly(scmMock.decorateUrl, {
                scmUri: childPipelineGitHubFooConfig.scmUri,
                scmContext,
                token: 'robin-token'
            });
            assert.calledOnce(childPipeline.sync);
            assert.notCalled(childPipeline.deactivate);
            assert.equal(childPipeline.state, 'ACTIVE');
        });
    });

    describe('get admin', () => {
        beforeEach(() => {
            scmMock.getReadOnlyInfo
                .withArgs({ scmContext: SCM_CONTEXT_GITLAB })
                .returns({ enabled: true, username: 'sd-buildbot', accessToken: 'tokenRO' });
            userFactoryMock.get.resolves({
                getPermissions: sinon.stub().resolves({
                    push: true
                })
            });
        });

        it('has an admin getter', () => {
            // when we fetch a user it resolves to a promise
            assert.isFunction(pipeline.admin.then);
            // and a factory is called to create that promise
            assert.called(userFactoryMock.get);

            // When we call pipeline.admin again it is still a promise
            assert.isFunction(pipeline.admin.then);
            // ...but the factory was not recreated, since the promise is stored
            // as the model's pipeline property, now
            assert.called(userFactoryMock.get);
        });
    });

    describe('getFirstAdmin', () => {
        const anotherSCMContext = 'github:git.screwdriver.com';

        const adminUserFromAnotherSCMContext = {
            id: 88,
            unsealToken: sinon.stub().resolves('foo'),
            username: 'ironMan'
        };

        beforeEach(() => {
            scmMock.getReadOnlyInfo
                .withArgs({ scmContext: SCM_CONTEXT_GITLAB })
                .returns({ enabled: true, username: 'sd-buildbot', accessToken: 'tokenRO' });
            getUserPermissionMocks({ username: 'batman', push: false, id: 66 });
            getUserPermissionMocks({ username: 'robin', push: true, id: 77 });

            pipeline.admins = { batman: true, robin: true };
            pipeline.adminUserIds = [77, 88];
            pipeline.update = sinon.stub().resolves('foo');

            userFactoryMock.list
                .withArgs({
                    page: 1,
                    count: 1,
                    params: { id: [77, 88], scmContext: anotherSCMContext }
                })
                .resolves([adminUserFromAnotherSCMContext]);
        });

        it('has an admin robin when scmContext is not specified', () => {
            const admin = pipeline.getFirstAdmin();

            return admin.then(realAdmin => {
                assert.equal(realAdmin.username, 'robin');
                assert.callCount(userFactoryMock.get, 3);
                assert.callCount(userFactoryMock.list, 0);
            });
        });

        it('has an admin robin when scmContext is same as the pipeline scmContext', () => {
            const admin = pipeline.getFirstAdmin({ scmContext });

            return admin.then(realAdmin => {
                assert.equal(realAdmin.username, 'robin');
                assert.callCount(userFactoryMock.get, 3);
                assert.callCount(userFactoryMock.list, 0);
            });
        });

        it('has an admin ironman when scmContext specified is not same as the pipeline scmContext', () => {
            const admin = pipeline.getFirstAdmin({ scmContext: anotherSCMContext });

            return admin.then(realAdmin => {
                assert.equal(realAdmin, adminUserFromAnotherSCMContext);
                assert.calledOnce(userFactoryMock.list);
                assert.callCount(userFactoryMock.get, 0);
            });
        });

        it('uses parent admin if read-only child pipeline', () => {
            // Create child pipeline with read-only SCM
            pipelineConfig.scmContext = 'gitlab:gitlab.com';
            pipelineConfig.configPipelineId = testId;
            pipeline = new PipelineModel(pipelineConfig);
            // Create parent pipeline with normal SCM
            pipelineConfig.scmContext = 'github:github.com';

            const parentPipeline = new PipelineModel(pipelineConfig);

            pipelineFactoryMock.get.withArgs(testId).resolves(parentPipeline);

            const admin = pipeline.getFirstAdmin();

            return admin.then(realAdmin => {
                assert.equal(realAdmin.username, 'robin');
                assert.callCount(userFactoryMock.get, 2);
                assert.callCount(userFactoryMock.list, 0);
            });
        });

        it('has no admin', () => {
            getUserPermissionMocks({ username: 'batman', push: false });
            getUserPermissionMocks({ username: 'robin', push: false });

            return pipeline
                .getFirstAdmin()
                .then(() => {
                    assert.fail('should not get here');
                })
                .catch(e => {
                    assert.isOk(e);
                    assert.equal(e.message, 'Pipeline has no admin');
                    assert.equal(e.output.statusCode, 403);
                    assert.callCount(userFactoryMock.get, 2);
                    assert.callCount(userFactoryMock.list, 0);
                });
        });

        it('has no admin for the specified scmContext which is not same as the pipeline scmContext', () => {
            userFactoryMock.list
                .withArgs({
                    page: 1,
                    count: 1,
                    params: { id: [77, 88], scmContext: anotherSCMContext }
                })
                .resolves([]);

            return pipeline
                .getFirstAdmin({ scmContext: anotherSCMContext })
                .then(() => {
                    assert.fail('should not get here');
                })
                .catch(e => {
                    assert.isOk(e);
                    assert.equal(e.message, `Pipeline has no admins from the scmContext ${anotherSCMContext}`);
                    assert.calledOnce(userFactoryMock.list);
                    assert.callCount(userFactoryMock.get, 0);
                });
        });

        it('catch 401 from get permission', () => {
            const error = new Error('fails to get permissions');

            error.status = 401;
            userFactoryMock.get.withArgs({ username: 'batman', scmContext }).resolves({
                unsealToken: sinon.stub().resolves('foo'),
                getPermissions: sinon.stub().throws(error),
                username: 'batman'
            });

            return pipeline.getFirstAdmin().then(realAdmin => {
                assert.equal(realAdmin.username, 'robin');
            });
        });

        it('catch 404 from get permission', () => {
            const error = new Error('Not found');

            error.status = 404;
            userFactoryMock.get.withArgs({ username: 'batman', scmContext }).resolves({
                unsealToken: sinon.stub().resolves('foo'),
                getPermissions: sinon.stub().throws(error),
                username: 'batman'
            });

            return pipeline.getFirstAdmin().then(realAdmin => {
                assert.equal(realAdmin.username, 'robin');
            });
        });

        it('does not catch other error', () => {
            const error = new Error('fails to get permissions');

            error.status = 403;
            userFactoryMock.get.withArgs({ username: 'batman', scmContext }).resolves({
                unsealToken: sinon.stub().resolves('foo'),
                getPermissions: sinon.stub().throws(error),
                username: 'batman'
            });

            return pipeline
                .getFirstAdmin()
                .then(() => {
                    assert.fail('should not get here');
                })
                .catch(e => {
                    assert.isOk(e);
                    assert.equal(e.message, 'fails to get permissions');
                });
        });
    });

    describe('get token', () => {
        beforeEach(() => {
            getUserPermissionMocks({ username: 'batman', push: true });
            getUserPermissionMocks({ username: 'robin', push: true });
            scmMock.getReadOnlyInfo
                .withArgs({ scmContext: SCM_CONTEXT_GITLAB })
                .returns({ enabled: true, username: 'sd-buildbot', accessToken: 'tokenRO' });
            pipeline.admins = { batman: true, robin: true };
            pipeline.update = sinon.stub().resolves('foo');
        });

        it('has an token getter', () =>
            pipeline.token.then(token => {
                assert.equal(token, 'foo');
            }));

        it('gets read-only token', () => {
            pipelineConfig.scmContext = 'gitlab:gitlab.com';
            pipelineConfig.configPipelineId = '456';

            pipeline = new PipelineModel(pipelineConfig);

            return pipeline.token.then(token => {
                assert.equal(token, 'tokenRO');
            });
        });
    });

    describe('get branch', () => {
        it('has an branch getter', () => {
            pipeline.branch.then(branch => {
                assert.equal(branch, 'master');
            });
        });

        it('return blank if scmUri is blank', () => {
            pipeline.scmUri = '';
            pipeline.branch.then(branch => {
                assert.equal(branch, '');
            });
        });

        it('return blank if scmUri is invalid', () => {
            pipeline.scmUri = 'github.com:1234';
            pipeline.branch.then(branch => {
                assert.equal(branch, '');
            });
        });
    });

    describe('get rootDir', () => {
        it('has an rootDir getter', () => {
            pipeline.scmUri = 'github.com:1234:branch:src/app/component';
            pipeline.rootDir.then(rootDir => {
                assert.equal(rootDir, 'src/app/component');
            });
        });

        it('return blank if scmUri is blank', () => {
            pipeline.scmUri = '';
            pipeline.rootDir.then(rootDir => {
                assert.equal(rootDir, '');
            });
        });

        it('return blank if scmUri is invalid', () => {
            pipeline.scmUri = 'github.com:1234:branch';
            pipeline.rootDir.then(rootDir => {
                assert.equal(rootDir, '');
            });
        });
    });

    describe('get pipelineJobs', () => {
        it('has a pipelineJobs getter', () => {
            const listConfig = {
                params: {
                    pipelineId: pipeline.id,
                    prParentJobId: null
                }
            };

            jobFactoryMock.list.resolves(null);
            // when we fetch jobs it resolves to a promise
            assert.isFunction(pipeline.pipelineJobs.then);
            // and a factory is called to create that promise
            assert.calledWith(jobFactoryMock.list, listConfig);

            // When we call pipeline.jobs again it is still a promise
            assert.isFunction(pipeline.pipelineJobs.then);
            // ...but the factory was not recreated, since the promise is stored
            // as the model's pipeline property, now
            assert.calledOnce(jobFactoryMock.list);
        });

        it('gets only pipelineJobs', () => {
            jobFactoryMock.list.resolves([mainJob, pr10]);

            return pipeline.pipelineJobs.then(value => {
                assert.deepEqual(value, [mainJob]);
            });
        });
    });

    describe('get secrets', () => {
        it('has a secrets getter', () => {
            const listConfig = {
                params: {
                    pipelineId: pipeline.id
                }
            };

            secretFactoryMock.list.resolves(null);
            // when we fetch secrets it resolves to a promise
            assert.isFunction(pipeline.secrets.then);
            // and a factory is called to create that promise
            assert.calledWith(secretFactoryMock.list, listConfig);

            // When we call pipeline.secrets again it is still a promise
            assert.isFunction(pipeline.secrets.then);
            // ...but the factory was not recreated, since the promise is stored
            // as the model's pipeline property, now
            assert.calledOnce(secretFactoryMock.list);
        });

        it("gets config pipeline's secrets", () => {
            const childPipelineId = 1234;

            pipelineConfig.id = childPipelineId;
            pipelineConfig.configPipelineId = pipeline.id;

            const childPipeline = new PipelineModel(pipelineConfig);

            const childPipelineSecrets = [
                {
                    name: 'TEST',
                    value: 'child test value',
                    allowInPR: true,
                    pipelineId: childPipeline.id
                }
            ];
            const configPipelineSecrets = [
                {
                    name: 'TEST',
                    value: 'config test value',
                    allowInPR: true,
                    pipelineId: pipeline.id
                },
                {
                    name: 'ANOTHER',
                    value: 'another value',
                    allowInPR: true,
                    pipelineId: pipeline.id
                }
            ];

            const childPipelineListConfig = {
                params: {
                    pipelineId: childPipeline.id
                }
            };
            const configPipelineListConfig = {
                params: {
                    pipelineId: pipeline.id
                }
            };

            secretFactoryMock.list.onCall(0).resolves(childPipelineSecrets);
            secretFactoryMock.list.onCall(1).resolves(configPipelineSecrets);

            return childPipeline.secrets.then(secrets => {
                // Both the configPipeline and childPipeline secrets are fetched
                assert.calledTwice(secretFactoryMock.list);
                assert.calledWith(secretFactoryMock.list, childPipelineListConfig);
                assert.calledWith(secretFactoryMock.list, configPipelineListConfig);
                // There should only be 2 secrets since both pipelines have a secret named 'TEST'
                assert.strictEqual(secrets.length, 2);
                // The 'TEST' secret should match that of the child pipeline
                assert.deepEqual(secrets[0], childPipelineSecrets[0]);
                // The secrets array should contain the config pipeline's 'ANOTHER' secret
                assert.deepEqual(secrets[1], configPipelineSecrets[1]);
            });
        });
    });

    describe('get config pipeline', () => {
        it('has a config pipeline getter', () => {
            const childPipeline = new PipelineModel(pipelineConfig);

            childPipeline.id = 2;
            childPipeline.configPipelineId = testId;

            pipelineFactoryMock.get.withArgs(testId).resolves(pipeline);

            childPipeline.configPipeline.then(configPipeline => {
                assert.deepEqual(configPipeline, pipeline);
            });
        });
    });

    describe('get jobs', () => {
        beforeEach(() => {
            getUserPermissionMocks({ username: 'janedoe', push: true });
            getUserPermissionMocks({ username: 'johnsmith', push: true });
            pipeline.admins = { janedoe: true, johnsmith: true };
            scmMock.getOpenedPRs.resolves([pr3Info, pr10Info]);
        });

        it('gets all jobs', () => {
            const expected = {
                params: {
                    pipelineId: testId,
                    archived: false
                }
            };

            const jobList = [publishJob, mainJob, pr10, pr3];
            const expectedJobs = [publishJob, mainJob, pr3, pr10];

            jobFactoryMock.list.resolves(jobList);

            return pipeline.getJobs().then(result => {
                assert.calledWith(jobFactoryMock.list, expected);
                assert.deepEqual(result, expectedJobs);
                assert.equal(result[2].title, pr3Info.title);
                assert.equal(result[2].url, pr3Info.url);
                assert.equal(result[2].userProfile, pr3Info.userProfile);
                assert.equal(result[3].title, pr10Info.title);
                assert.equal(result[3].url, pr10Info.url);
                assert.equal(result[3].userProfile, pr10Info.userProfile);
            });
        });

        it('only gets PR jobs', () => {
            const config = {
                type: 'pr'
            };
            const expected = {
                params: {
                    pipelineId: testId,
                    archived: false
                }
            };
            const jobList = [publishJob, mainJob, pr10, pr3];
            const expectedJobs = [pr3, pr10];

            jobFactoryMock.list.resolves(jobList);

            return pipeline.getJobs(config).then(result => {
                assert.calledWith(jobFactoryMock.list, expected);
                assert.deepEqual(result, expectedJobs);
                assert.equal(result[0].title, pr3Info.title);
                assert.equal(result[0].url, pr3Info.url);
                assert.equal(result[0].userProfile, pr3Info.userProfile);
                assert.equal(result[1].title, pr10Info.title);
                assert.equal(result[1].url, pr10Info.url);
                assert.equal(result[1].userProfile, pr10Info.userProfile);
            });
        });

        it('still gets PR jobs if scm.getOpenedPRs failed', () => {
            const config = {
                type: 'pr'
            };
            const expected = {
                params: {
                    pipelineId: testId,
                    archived: false
                }
            };
            const jobList = [publishJob, mainJob, pr10, pr3];
            const expectedJobs = [pr3, pr10];

            jobFactoryMock.list.resolves(jobList);
            scmMock.getOpenedPRs.rejects(new Error('user account suspened'));

            return pipeline.getJobs(config).then(result => {
                assert.calledWith(jobFactoryMock.list, expected);
                assert.deepEqual(result, expectedJobs);
            });
        });

        it('only gets Pipeline jobs', () => {
            const config = {
                type: 'pipeline'
            };
            const expected = {
                params: {
                    pipelineId: testId,
                    archived: false
                }
            };
            const jobList = [publishJob, mainJob, pr10, pr3];
            const expectedJobs = [publishJob, mainJob];

            jobFactoryMock.list.resolves(jobList);

            return pipeline.getJobs(config).then(result => {
                assert.calledWith(jobFactoryMock.list, expected);
                assert.deepEqual(result, expectedJobs);
            });
        });

        it('gets archived jobs', () => {
            const config = {
                params: {
                    archived: true
                }
            };
            const expected = {
                params: {
                    pipelineId: testId,
                    archived: true
                }
            };

            publishJob.archived = true;

            const jobList = [publishJob, mainJob];

            jobFactoryMock.list.resolves(jobList);

            return pipeline.getJobs(config).then(result => {
                assert.calledWith(jobFactoryMock.list, expected);
                assert.deepEqual(result, [publishJob]);
            });
        });
    });

    describe('get events', () => {
        const events = [
            {
                id: '12345f642bbfd1886623964b4cff12db59869e5d'
            },
            {
                id: '12855123cc7f1b808aac07feff24d7d5362cc215'
            }
        ];

        it('gets a list of events', () => {
            const expected = {
                params: {
                    pipelineId: testId,
                    type: 'pipeline'
                },
                sort: 'descending'
            };

            eventFactoryMock.list.resolves(events);

            return pipeline.getEvents().then(result => {
                assert.calledWith(eventFactoryMock.list, expected);
                assert.deepEqual(result, events);
            });
        });

        it('merges the passed in config with the default config', () => {
            const expected = {
                params: {
                    pipelineId: testId,
                    type: 'pr'
                },
                sort: 'descending'
            };

            eventFactoryMock.list.resolves(events);

            return pipeline
                .getEvents({
                    params: {
                        type: 'pr'
                    }
                })
                .then(() => {
                    assert.calledWith(eventFactoryMock.list, expected);
                });
        });

        it('rejects with errors', () => {
            eventFactoryMock.list.rejects(new Error('cannotgetit'));

            return pipeline
                .getEvents()
                .then(() => {
                    assert.fail('Should not get here');
                })
                .catch(err => {
                    assert.instanceOf(err, Error);
                    assert.equal(err.message, 'cannotgetit');
                });
        });
    });

    describe('get builds', () => {
        const builds = [
            {
                id: '777'
            },
            {
                id: '778'
            },
            {
                id: '779'
            }
        ];
        const events = [
            {
                id: '12345f642bbfd1886623964b4cff12db59869e5d',
                getBuilds: sinon.stub().resolves(builds)
            },
            {
                id: '12855123cc7f1b808aac07feff24d7d5362cc215',
                getBuilds: sinon.stub().resolves(builds)
            }
        ];
        const groupEventId = 999;

        beforeEach(() => {
            getUserPermissionMocks({ username: 'janedoe', push: true });
            getUserPermissionMocks({ username: 'johnsmith', push: true });
            pipeline.admins = { janedoe: true, johnsmith: true };
            scmMock.getOpenedPRs.resolves([pr3Info, pr10Info]);
        });

        it('gets a list of builds by groupEventId', () => {
            const expected = {
                params: { groupEventId }
            };

            eventFactoryMock.list.resolves(events);

            return pipeline.getBuilds({ params: { groupEventId } }).then(result => {
                assert.calledWith(eventFactoryMock.list, expected);
                assert.deepEqual(result, builds.concat(builds));
            });
        });

        it('returns empty array when no events found for groupEventId', () => {
            const expected = {
                params: { groupEventId }
            };

            eventFactoryMock.list.resolves([]);

            return pipeline.getBuilds({ params: { groupEventId } }).then(result => {
                assert.calledWith(eventFactoryMock.list, expected);
                assert.deepEqual(result, []);
            });
        });

        it('gets latest builds', () => {
            const expected = {
                groupEventId
            };

            buildFactoryMock.getLatestBuilds.resolves(builds);

            return pipeline
                .getBuilds({
                    params: {
                        groupEventId,
                        latest: true
                    }
                })
                .then(result => {
                    assert.calledWith(buildFactoryMock.getLatestBuilds, expected);
                    assert.notCalled(buildFactoryMock.list);
                    assert.deepEqual(result, builds);
                });
        });

        it('gets a list of builds with default pagination', () => {
            const expected = {
                params: { jobId: [99999, 99998, 99996, 99997] },
                paginate: { count: 10 },
                sort: 'descending'
            };

            jobFactoryMock.list.resolves([publishJob, mainJob, pr10, pr3]);
            buildFactoryMock.list.resolves(builds);

            return pipeline.getBuilds({}).then(result => {
                assert.calledWith(buildFactoryMock.list, expected);
                assert.deepEqual(result, builds);
            });
        });

        it('gets a list of builds and does not pass through latest when groupEventId not set', () => {
            const expected = {
                params: { jobId: [99999, 99998, 99996, 99997] },
                paginate: { count: 300, page: 2 },
                sort: 'descending'
            };

            jobFactoryMock.list.resolves([publishJob, mainJob, pr10, pr3]);
            buildFactoryMock.list.resolves(builds);

            return pipeline.getBuilds({ params: { latest: true }, paginate: { count: 300, page: 2 } }).then(result => {
                assert.calledWith(buildFactoryMock.list, expected);
                assert.deepEqual(result, builds);
            });
        });

        it('rejects with errors', () => {
            jobFactoryMock.list.resolves([publishJob, mainJob, pr10, pr3]);
            buildFactoryMock.list.rejects(new Error('cannotgetit'));

            return pipeline
                .getBuilds()
                .then(() => {
                    assert.fail('Should not get here');
                })
                .catch(err => {
                    assert.instanceOf(err, Error);
                    assert.equal(err.message, 'cannotgetit');
                });
        });
    });

    describe('getConfiguration', () => {
        let parserConfig;
        let getFileConfig;

        beforeEach(() => {
            getFileConfig = {
                scmUri,
                scmContext,
                path: 'screwdriver.yaml',
                token: 'foo',
                scmRepo: {
                    branch: 'branch',
                    url: 'https://host/owner/repo/tree/branch',
                    name: 'owner/repo'
                }
            };
            parserConfig = {
                yaml: SCM_CONTEXT_GITHUB,
                templateFactory: templateFactoryMock,
                buildClusterFactory: buildClusterFactoryMock,
                pipelineTemplateVersionFactory: pipelineTemplateVersionFactoryMock,
                pipelineTemplateTagFactory: pipelineTemplateTagFactoryMock,
                pipelineTemplateFactory: pipelineTemplateFactoryMock,
                notificationsValidationErr: true,
                maxTotalMergeKeys: 10000
            };
            scmMock.getFile.resolves(SCM_CONTEXT_GITHUB);
            parserMock.withArgs(parserConfig).resolves(PARSED_YAML);
            parserMock.withArgs('', templateFactoryMock, buildClusterFactoryMock).resolves('DEFAULT_YAML');
            getUserPermissionMocks({ username: 'batman', push: true });
            getUserPermissionMocks({ username: 'robin', push: true });
            pipeline.admins = { batman: true, robin: true };
            pipeline.update = sinon.stub().resolves('foo');
        });

        it('gets pipeline config', () =>
            pipeline.getConfiguration().then(config => {
                assert.equal(config, PARSED_YAML);
                assert.calledWith(scmMock.getFile, getFileConfig);
                assert.calledWith(parserMock, parserConfig);
            }));

        it('flags the config as missing when screwdriver.yaml is empty', () => {
            scmMock.getFile.resolves('');
            parserMock.withArgs({ ...parserConfig, yaml: '' }).resolves({ ...PARSED_YAML_WITH_ERRORS });

            return pipeline.getConfiguration().then(config => {
                assert.isTrue(config.configMissing);
            });
        });

        it('flags the config as missing when the SCM returns no file content at all', () => {
            scmMock.getFile.resolves(null);
            parserMock.withArgs({ ...parserConfig, yaml: null }).resolves({ ...PARSED_YAML_WITH_ERRORS });

            return pipeline.getConfiguration().then(config => {
                assert.isTrue(config.configMissing);
            });
        });

        it('flags the config as missing when screwdriver.yaml is only whitespace', () => {
            scmMock.getFile.resolves(' \n\t\n');
            parserMock.withArgs({ ...parserConfig, yaml: ' \n\t\n' }).resolves({ ...PARSED_YAML_WITH_ERRORS });

            return pipeline.getConfiguration().then(config => {
                assert.isTrue(config.configMissing);
            });
        });

        it('does not flag the config as missing when the yaml has errors', () => {
            parserMock.withArgs(parserConfig).resolves({ ...PARSED_YAML_WITH_ERRORS });

            return pipeline.getConfiguration().then(config => {
                assert.isOk(config.errors);
                assert.isUndefined(config.configMissing);
            });
        });

        it('passes triggerFactoryMock and pipelineId if external join flag is true', () => {
            pipelineFactoryMock.getExternalJoinFlag.returns(true);
            parserConfig.triggerFactory = triggerFactoryMock;
            parserConfig.pipelineId = testId;

            return pipeline.getConfiguration().then(config => {
                assert.equal(config, PARSED_YAML);
                assert.calledWith(scmMock.getFile, getFileConfig);
                assert.calledWith(parserMock, parserConfig);
            });
        });

        it('gets pipeline config with provider config', () => {
            const loadAllSpy = sinon.spy(yamlParser, 'loadAll');
            const loadSpy = sinon.spy(yamlParser, 'load');

            getFileConfig = {
                scmUri,
                scmContext,
                path: 'screwdriver.yaml',
                token: 'foo',
                scmRepo: {
                    branch: 'branch',
                    url: 'https://host/owner/repo/tree/branch',
                    name: 'owner/repo'
                },
                ref: 'bar'
            };
            parserConfig = {
                yaml: loadData(YAML_WITH_PROVIDER),
                templateFactory: templateFactoryMock,
                buildClusterFactory: buildClusterFactoryMock,
                pipelineTemplateVersionFactory: pipelineTemplateVersionFactoryMock,
                pipelineTemplateTagFactory: pipelineTemplateTagFactoryMock,
                pipelineTemplateFactory: pipelineTemplateFactoryMock,
                notificationsValidationErr: true,
                maxTotalMergeKeys: 10000
            };
            scmMock.getFile.onCall(0).resolves(loadData(YAML_WITH_PROVIDER_FILE_PATH));
            scmMock.getFile.onCall(1).resolves(loadData(SHARED_PROVIDER_YAML));
            scmMock.getFile.onCall(2).resolves(loadData(PROVIDER_YAML));
            parserMock.withArgs(parserConfig).resolves(PARSED_YAML_WITH_PROVIDER);

            return pipeline
                .getConfiguration({ ref: 'bar' })
                .then(config => {
                    assert.calledWith(loadAllSpy, loadData(YAML_WITH_PROVIDER_FILE_PATH), {
                        schema: YAML_SCHEMA,
                        maxTotalMergeKeys: 10000
                    });
                    assert.alwaysCalledWithMatch(loadSpy, sinon.match.string, {
                        schema: YAML_SCHEMA,
                        maxTotalMergeKeys: 10000
                    });
                    assert.calledWith(parserMock, parserConfig);
                    assert.deepEqual(config, PARSED_YAML_WITH_PROVIDER);
                    assert.calledWith(scmMock.getFile.thirdCall, {
                        scmUri: 'github.com:12345:master',
                        scmContext: 'github:github.com',
                        path: 'git@github.com:screwdriver-cd/provider.git:configuration/aws/provider.yaml',
                        token: 'foo',
                        scmRepo: {
                            branch: 'branch',
                            url: 'https://host/owner/repo/tree/branch',
                            name: 'owner/repo'
                        }
                    });
                    assert.calledWith(scmMock.getFile.firstCall, getFileConfig);
                })
                .finally(() => {
                    loadAllSpy.restore();
                    loadSpy.restore();
                });
        });

        it('gets pipeline config from an alternate ref', () => {
            getFileConfig.ref = 'bar';

            return pipeline.getConfiguration({ ref: 'bar' }).then(config => {
                assert.equal(config, PARSED_YAML);
                assert.calledWith(scmMock.getFile, getFileConfig);
                assert.calledWith(parserMock, parserConfig);
            });
        });

        it('gets config from external config pipeline', () => {
            pipeline.configPipelineId = 1;

            return pipeline.getConfiguration().then(config => {
                assert.calledWith(configPipelineMock.getConfiguration, { id: testId, ref: undefined });
                assert.equal(config, EXTERNAL_PARSED_YAML);
            });
        });

        it('gets config from external config pipeline with an alternate ref', () => {
            pipeline.configPipelineId = 1;

            return pipeline
                .getConfiguration({
                    ref: 'bar'
                })
                .then(config => {
                    assert.calledWith(configPipelineMock.getConfiguration, {
                        id: testId,
                        ref: 'bar'
                    });
                    assert.equal(config, EXTERNAL_PARSED_YAML);
                });
        });

        it('does not pass PR ref when get config from external pipeline', () => {
            pipeline.configPipelineId = 1;

            return pipeline
                .getConfiguration({
                    ref: 'pull/1/ref',
                    isPR: true
                })
                .then(config => {
                    assert.calledWith(configPipelineMock.getConfiguration, {});
                    assert.equal(config, EXTERNAL_PARSED_YAML);
                });
        });

        it('returns error on scm fetch errors', async () => {
            getFileConfig.ref = 'foobar';
            scmMock.getFile.rejects(new Error('cannotgetit'));

            let errMessage = '';

            try {
                await pipeline.getConfiguration({ ref: 'foobar' });
            } catch (err) {
                errMessage = err.message;
            }

            assert.calledWith(scmMock.getFile, getFileConfig);
            assert.equal(errMessage, 'pipelineId:123: Failed to fetch screwdriver.yaml.');
        });
    });

    describe('update', () => {
        it('multipleBuildClusterDisabled without annotations and updates a pipelines scm repository and branch ', () => {
            const expected = {
                params: {
                    admins: { d2lam: true },
                    id: testId,
                    name: 'owner/repo',
                    scmContext,
                    scmRepo,
                    scmUri
                },
                table: 'pipelines'
            };

            userFactoryMock.get
                .withArgs({
                    username: 'd2lam',
                    scmContext
                })
                .resolves({
                    unsealToken: sinon.stub().resolves('foo'),
                    getPermissions: sinon.stub().resolves({
                        push: true
                    })
                });
            datastore.update.resolves({});

            pipeline.scmUri = scmUri;
            pipeline.scmContext = scmContext;
            pipeline.admins = {
                d2lam: true
            };

            return pipeline.update().then(p => {
                assert.calledWith(scmMock.decorateUrl, {
                    scmUri,
                    scmContext,
                    token: 'foo'
                });
                assert.calledWith(datastore.update, expected);
                assert.ok(p);
            });
        });

        it('multipleBuildClusterDisabled with annotations and updates a pipelines scm repository and branch', () => {
            const expected = {
                params: {
                    admins: { d2lam: true },
                    id: testId,
                    name: 'owner/repo',
                    scmContext,
                    scmRepo,
                    scmUri,
                    annotations: {
                        'screwdriver.cd/prChain': 'fork'
                    }
                },
                table: 'pipelines'
            };

            userFactoryMock.get
                .withArgs({
                    username: 'd2lam',
                    scmContext
                })
                .resolves({
                    unsealToken: sinon.stub().resolves('foo'),
                    getPermissions: sinon.stub().resolves({
                        push: true
                    })
                });
            datastore.update.resolves({});

            pipeline.scmUri = scmUri;
            pipeline.scmContext = scmContext;
            pipeline.admins = {
                d2lam: true
            };
            pipeline.annotations = {
                'screwdriver.cd/prChain': 'fork'
            };

            return pipeline.update().then(p => {
                assert.calledWith(scmMock.decorateUrl, {
                    scmUri,
                    scmContext,
                    token: 'foo'
                });
                assert.calledWith(datastore.update, expected);
                assert.ok(p);
            });
        });

        it(
            'multipleBuildClusterEnabled - without annotation - ' +
                'updates a pipelines scm repository and branch - ' +
                'pick screwdriver build cluster',
            () => {
                const expected = {
                    params: {
                        admins: { d2lam: true },
                        id: testId,
                        name: 'owner/repo',
                        scmContext,
                        scmRepo,
                        scmUri,
                        annotations: {
                            'screwdriver.cd/buildCluster': 'sd1'
                        }
                    },
                    table: 'pipelines'
                };

                userFactoryMock.get
                    .withArgs({
                        username: 'd2lam',
                        scmContext
                    })
                    .resolves({
                        unsealToken: sinon.stub().resolves('foo'),
                        getPermissions: sinon.stub().resolves({
                            push: true
                        })
                    });

                datastore.update.resolves({});
                buildClusterFactoryMock.list.resolves(sdBuildClusters);

                pipeline.scmUri = scmUri;
                pipeline.scmContext = scmContext;
                pipeline.admins = {
                    d2lam: true
                };

                return pipeline.update().then(p => {
                    assert.calledWith(scmMock.decorateUrl, {
                        scmUri,
                        scmContext,
                        token: 'foo'
                    });
                    assert.calledWith(datastore.update, expected);
                    assert.ok(p);
                });
            }
        );

        it(
            'multipleBuildClusterEnabled - without cluster annotation - ' +
                'updates a pipelines scm repository and branch - ' +
                'pick screwdriver build cluster',
            () => {
                const expected = {
                    params: {
                        admins: { d2lam: true },
                        id: testId,
                        name: 'owner/repo',
                        scmContext,
                        scmRepo,
                        scmUri,
                        annotations: {
                            'screwdriver.cd/prChain': 'fork',
                            'screwdriver.cd/buildCluster': 'sd1'
                        }
                    },
                    table: 'pipelines'
                };

                userFactoryMock.get
                    .withArgs({
                        username: 'd2lam',
                        scmContext
                    })
                    .resolves({
                        unsealToken: sinon.stub().resolves('foo'),
                        getPermissions: sinon.stub().resolves({
                            push: true
                        })
                    });

                datastore.update.resolves({});
                buildClusterFactoryMock.list.resolves(sdBuildClusters);

                pipeline.scmUri = scmUri;
                pipeline.scmContext = scmContext;
                pipeline.admins = {
                    d2lam: true
                };
                pipeline.annotations = {
                    'screwdriver.cd/prChain': 'fork'
                };

                return pipeline.update().then(p => {
                    assert.calledWith(scmMock.decorateUrl, {
                        scmUri,
                        scmContext,
                        token: 'foo'
                    });
                    assert.calledWith(datastore.update, expected);
                    assert.ok(p);
                });
            }
        );

        it(
            'multipleBuildClusterEnabled - with cluster annotation - ' +
                'updates a pipelines scm repository and branch',
            () => {
                const expected = {
                    params: {
                        admins: { d2lam: true },
                        id: testId,
                        name: 'screwdriver/ui',
                        scmContext,
                        scmRepo: {
                            branch: 'master',
                            name: 'screwdriver/ui',
                            url: 'https://github.com/owner/repo/tree/master'
                        },
                        scmUri,
                        annotations: { 'screwdriver.cd/buildCluster': 'iOS' }
                    },
                    table: 'pipelines'
                };

                userFactoryMock.get
                    .withArgs({
                        username: 'd2lam',
                        scmContext
                    })
                    .resolves({
                        unsealToken: sinon.stub().resolves('foo'),
                        getPermissions: sinon.stub().resolves({
                            push: true
                        })
                    });

                datastore.update.resolves({});
                buildClusterFactoryMock.list.resolves(sdBuildClusters);
                scmMock.decorateUrl.resolves({
                    branch: 'master',
                    name: 'screwdriver/ui',
                    url: 'https://github.com/owner/repo/tree/master'
                });
                pipeline.scmUri = scmUri;
                pipeline.scmContext = scmContext;
                pipeline.admins = {
                    d2lam: true
                };
                pipeline.annotations = { 'screwdriver.cd/buildCluster': 'iOS' };

                return pipeline.update().then(p => {
                    assert.calledWith(scmMock.decorateUrl, {
                        scmUri,
                        scmContext,
                        token: 'foo'
                    });
                    assert.calledWith(datastore.update, expected);
                    assert.ok(p);
                });
            }
        );

        it('throws err if the pipeline is unauthorized to use the build cluster', () => {
            userFactoryMock.get
                .withArgs({
                    username: 'd2lam',
                    scmContext
                })
                .resolves({
                    unsealToken: sinon.stub().resolves('foo'),
                    getPermissions: sinon.stub().resolves({
                        push: true
                    })
                });
            datastore.update.resolves({});
            buildClusterFactoryMock.list.resolves(sdBuildClusters);
            pipeline.scmUri = scmUri;
            pipeline.scmContext = scmContext;
            pipeline.admins = {
                d2lam: true
            };
            pipeline.annotations = { 'screwdriver.cd/buildCluster': 'iOS' };

            return pipeline.update().catch(err => {
                assert.instanceOf(err, Error);
                assert.strictEqual(err.message, 'This pipeline is not authorized to use this build cluster.');
            });
        });

        it('throws err if the build cluster specified does not exist', () => {
            userFactoryMock.get
                .withArgs({
                    username: 'd2lam',
                    scmContext
                })
                .resolves({
                    unsealToken: sinon.stub().resolves('foo'),
                    getPermissions: sinon.stub().resolves({
                        push: true
                    })
                });
            datastore.update.resolves({});
            buildClusterFactoryMock.get.resolves(null);
            pipeline.scmUri = scmUri;
            pipeline.scmContext = scmContext;
            pipeline.admins = {
                d2lam: true
            };
            pipeline.annotations = { 'screwdriver.cd/buildCluster': 'iOS' };

            return pipeline.update().catch(err => {
                assert.instanceOf(err, Error);
                assert.strictEqual(
                    err.message,
                    'Cluster specified in screwdriver.cd/buildCluster iOS ' +
                        `for scmContext ${pipeline.scmContext} and group default does not exist.`
                );
                assert.strictEqual(err.statusCode, 400);
            });
        });

        it('updates a pipelines scm repository and branch when the scmUri does not change', () => {
            const expected = {
                params: {
                    admins: { d2lam: true },
                    id: testId,
                    name: 'owner/repo',
                    scmContext,
                    scmRepo,
                    scmUri
                },
                table: 'pipelines'
            };

            userFactoryMock.get
                .withArgs({
                    username: 'd2lam',
                    scmContext
                })
                .resolves({
                    unsealToken: sinon.stub().resolves('foo'),
                    getPermissions: sinon.stub().resolves({
                        push: true
                    })
                });
            datastore.update.resolves({});
            pipeline.admins = {
                d2lam: true
            };

            return pipeline.update().then(p => {
                assert.calledWith(scmMock.decorateUrl, {
                    scmUri,
                    scmContext,
                    token: 'foo'
                });
                assert.calledWith(datastore.update, expected);
                assert.ok(p);
            });
        });

        it('persists the full SCM identity unit together so a migration cannot half-update the row', () => {
            // Regression: scmRepo/name are re-derived from (scmUri, scmContext) on every
            // update, but scmUri used to be written only when explicitly reassigned. After
            // an SCM migration this could persist scmRepo on the new SCM while leaving
            // scmUri/scmContext on the old one. scmUri, scmContext, scmRepo and name must
            // be written in a single datastore update.
            const newScmUri = 'enterprise-cloud.com:12345:master';
            const newScmRepo = {
                branch: 'master',
                url: 'https://enterprise-cloud.com/owner/repo/tree/master',
                name: 'owner/repo'
            };

            userFactoryMock.get
                .withArgs({
                    username: 'd2lam',
                    scmContext: SCM_CONTEXT_GHEC
                })
                .resolves({
                    unsealToken: sinon.stub().resolves('foo'),
                    getPermissions: sinon.stub().resolves({
                        push: true
                    })
                });
            scmMock.decorateUrl.resolves(newScmRepo);
            datastore.update.resolves({});

            pipeline.scmUri = newScmUri;
            pipeline.scmContext = SCM_CONTEXT_GHEC;
            pipeline.admins = {
                d2lam: true
            };

            return pipeline.update().then(() => {
                assert.calledOnce(datastore.update);
                const { params } = datastore.update.getCall(0).args[0];

                assert.strictEqual(params.scmUri, newScmUri);
                assert.strictEqual(params.scmContext, SCM_CONTEXT_GHEC);
                assert.deepEqual(params.scmRepo, newScmRepo);
                assert.strictEqual(params.name, newScmRepo.name);
            });
        });
    });

    describe('enable/disable', () => {
        it('enable persists state and change details without an SCM admin', () => {
            const stateChangeTime = '2026-10-09T00:00:00.000Z';

            pipeline.state = 'DISABLED';
            pipeline.admins = {};
            pipeline.adminUserIds = [];
            scmMock.decorateUrl.rejects(new Error('SCM unavailable'));
            datastore.update.resolves({});

            return pipeline
                .enable({
                    stateChanger: 'sd-admin',
                    stateChangeTime,
                    stateChangeMessage: 'Emergency maintenance'
                })
                .then(() => {
                    assert.notCalled(userFactoryMock.get);
                    assert.notCalled(scmMock.decorateUrl);
                    assert.calledOnce(datastore.update);

                    const { params } = datastore.update.getCall(0).args[0];

                    assert.strictEqual(params.state, 'ACTIVE');
                    assert.strictEqual(params.stateChanger, 'sd-admin');
                    assert.strictEqual(params.stateChangeTime, stateChangeTime);
                    assert.strictEqual(params.stateChangeMessage, 'Emergency maintenance');
                    assert.strictEqual(pipeline.state, 'ACTIVE');
                });
        });

        it('disable persists state and change details without an SCM admin', () => {
            const stateChangeTime = '2026-10-09T00:00:00.000Z';

            pipeline.state = 'ACTIVE';
            pipeline.admins = {};
            pipeline.adminUserIds = [];
            scmMock.decorateUrl.rejects(new Error('SCM unavailable'));
            datastore.update.resolves({});

            return pipeline
                .disable({
                    stateChanger: 'sd-admin',
                    stateChangeTime,
                    stateChangeMessage: 'Emergency maintenance'
                })
                .then(() => {
                    assert.notCalled(userFactoryMock.get);
                    assert.notCalled(scmMock.decorateUrl);
                    assert.calledOnce(datastore.update);

                    const { params } = datastore.update.getCall(0).args[0];

                    assert.strictEqual(params.state, 'DISABLED');
                    assert.strictEqual(params.stateChanger, 'sd-admin');
                    assert.strictEqual(params.stateChangeTime, stateChangeTime);
                    assert.strictEqual(params.stateChangeMessage, 'Emergency maintenance');
                    assert.strictEqual(pipeline.state, 'DISABLED');
                });
        });
    });

    describe('deactivate', () => {
        it('persists INACTIVE state without re-decorating the SCM url', () => {
            // The pipeline's SCM context may be unreachable (e.g. the parent migrated away), so
            // decorateUrl would throw. deactivate() must still persist the state, unlike update().
            scmMock.decorateUrl.rejects(new Error('repo no longer exists'));
            datastore.update.resolves({});

            return pipeline.deactivate().then(() => {
                assert.notCalled(scmMock.decorateUrl);
                assert.calledOnce(datastore.update);

                const { params } = datastore.update.getCall(0).args[0];

                assert.strictEqual(params.state, 'INACTIVE');
                assert.strictEqual(pipeline.state, 'INACTIVE');
            });
        });

        it('merges config overrides before persisting', () => {
            scmMock.decorateUrl.rejects(new Error('should not be called'));
            datastore.update.resolves({});

            return pipeline
                .deactivate({ admins: { batman: true }, adminUserIds: [44], configPipelineId: 999 })
                .then(() => {
                    assert.notCalled(scmMock.decorateUrl);

                    const { params } = datastore.update.getCall(0).args[0];

                    assert.strictEqual(params.state, 'INACTIVE');
                    assert.deepEqual(params.admins, { batman: true });
                    assert.deepEqual(params.adminUserIds, [44]);
                    assert.strictEqual(params.configPipelineId, 999);
                });
        });
    });

    describe('remove', () => {
        const testEvent = {
            pipelineId: testId,
            remove: sinon.stub().resolves(null),
            sha: '1a6559a40e72c8bbe7def302e85d63f68ef177e4',
            type: 'pipeline',
            username: 'd2lam'
        };
        const secret = {
            name: 'TEST',
            value: 'testvalue',
            allowInPR: true,
            pipelineId: testId,
            remove: sinon.stub().resolves(null)
        };
        const token = {
            name: 'TEST_TOKEN',
            pipelineId: testId,
            remove: sinon.stub().resolves(null)
        };
        const trigger = {
            src: '~sd@123:main',
            dest: '~sd@345:main',
            remove: sinon.stub().resolves(null)
        };
        const collection = {
            name: 'TEST_COLLECTION',
            pipelineIds: [testId, 456],
            update: sinon.stub().resolves(null)
        };

        beforeEach(() => {
            datastore.update.resolves();
            buildFactoryMock.list.resolves([]);
            eventFactoryMock.list.resolves([]);
            jobFactoryMock.list.resolves([]);
            collectionFactoryMock.list.resolves([collection]);
            secretFactoryMock.list.resolves([secret]);
            tokenFactoryMock.list.resolves([token]);
            triggerFactoryMock.list.resolves([trigger]);
        });

        afterEach(() => {
            eventFactoryMock.list.reset();
            jobFactoryMock.list.reset();
            secretFactoryMock.list.reset();
            stageFactoryMock.list.reset();
            stageBuildFactoryMock.list.reset();
            tokenFactoryMock.list.reset();
            collectionFactoryMock.list.reset();
            triggerFactoryMock.list.reset();
            publishJob.remove.reset();
            mainJob.remove.reset();
            blahJob.remove.reset();
            secret.remove.reset();
            token.remove.reset();
            trigger.remove.reset();
        });

        it('removes secrets, stages and stageBuilds, tokens, and triggers', () =>
            pipeline.remove().then(() => {
                assert.calledOnce(secretFactoryMock.list);
                assert.calledOnce(secret.remove);
                assert.calledOnce(stageFactoryMock.list);
                assert.calledOnce(stageBuildFactoryMock.list);
                assert.calledOnce(tokenFactoryMock.list);
                assert.calledOnce(token.remove);
                assert.calledWith(triggerFactoryMock.list, { params: { dest: [] } });
                assert.callCount(jobFactoryMock.list, 4);
                assert.calledOnce(triggerFactoryMock.list);
                assert.calledOnce(trigger.remove);
                assert.calledOnce(datastore.remove); // delete self
                assert.strictEqual(pipeline.state, 'DELETING');
                assert.calledOnce(datastore.update);
            }));

        it('does not remove stage or stageBuilds if stages does not exist', () => {
            stageFactoryMock.list.resolves([]);

            return pipeline.remove().then(() => {
                assert.calledOnce(secretFactoryMock.list);
                assert.calledOnce(secret.remove);
                assert.calledOnce(stageFactoryMock.list);
                assert.notCalled(stageBuildFactoryMock.list);
                assert.calledOnce(tokenFactoryMock.list);
                assert.calledOnce(token.remove);
                assert.calledWith(triggerFactoryMock.list, { params: { dest: [] } });
                assert.callCount(jobFactoryMock.list, 4);
                assert.calledOnce(triggerFactoryMock.list);
                assert.calledOnce(trigger.remove);
            });
        });

        it('remove jobs recursively', () => {
            const nonArchivedMatcher = sinon.match(function (value) {
                return value && value.params && value.params.archived === false;
            });
            const archivedMatcher = sinon.match(function (value) {
                return value && value.params && value.params.archived === true;
            });

            // Get jobs to check wheather builds are running
            jobFactoryMock.list.withArgs(nonArchivedMatcher).onCall(0).resolves([]);

            // Get jobs when remove triggers
            jobFactoryMock.list.withArgs(nonArchivedMatcher).onCall(1).resolves([]);

            // Get jobs to remove
            jobFactoryMock.list.withArgs(nonArchivedMatcher).onCall(2).resolves([publishJob, mainJob]);
            jobFactoryMock.list.withArgs(nonArchivedMatcher).onCall(3).resolves([publishJob, mainJob]);
            jobFactoryMock.list.withArgs(nonArchivedMatcher).onCall(4).resolves([publishJob, mainJob]);
            jobFactoryMock.list.withArgs(nonArchivedMatcher).onCall(5).resolves([]);
            jobFactoryMock.list.withArgs(archivedMatcher).onCall(0).resolves([blahJob]);
            jobFactoryMock.list.withArgs(archivedMatcher).onCall(1).resolves([blahJob]);
            jobFactoryMock.list.withArgs(archivedMatcher).onCall(2).resolves([]);

            return pipeline.remove().then(() => {
                assert.callCount(jobFactoryMock.list, 9);

                // Delete all the jobs
                assert.callCount(publishJob.remove, 3);
                assert.callCount(mainJob.remove, 3);
                assert.callCount(blahJob.remove, 2);

                // Delete the pipeline
                assert.calledOnce(datastore.remove);
            });
        });

        it('does not remove pipeline when it has running builds', () => {
            buildFactoryMock.list.resolves([{ status: 'RUNNING' }]);

            return pipeline
                .remove()
                .then(() => {
                    assert.fail('should not get here');
                })
                .catch(err => {
                    assert.isOk(err);
                    assert.equal(err.message, 'Some builds are still running.');
                });
        });

        it('does not remove pipeline when it is being deleted', () => {
            pipeline.state = 'DELETING';

            return pipeline
                .remove()
                .then(() => {
                    assert.fail('should not get here');
                })
                .catch(err => {
                    assert.isOk(err);
                    assert.equal(err.message, 'This pipeline is being deleted.');
                });
        });

        it('fail if getJobs returns error', () => {
            jobFactoryMock.list.rejects(new Error('error'));

            return pipeline
                .remove()
                .then(() => {
                    assert.fail('should not get here');
                })
                .catch(err => {
                    assert.isOk(err);
                    assert.equal(err.message, 'error');
                });
        });

        it('update collection associated with pipeline', () => {
            const expected = [456];
            const search = {
                field: 'pipelineIds',
                keyword: `%${testId}%`
            };

            return pipeline.remove().then(() => {
                assert.calledWith(collectionFactoryMock.list, { search });
                assert.deepEqual(collection.pipelineIds, expected);
                assert.calledOnce(collection.update);
            });
        });

        it('fail if fail to get collections', () => {
            collectionFactoryMock.list.rejects(new Error('error'));

            return pipeline
                .remove()
                .then(() => {
                    assert.fail('should not get here');
                })
                .catch(err => {
                    assert.isOk(err);
                    assert.equal(err.message, 'error');
                });
        });

        it('fail if job.remove returns error', () => {
            publishJob.remove.rejects(new Error('error removing job'));
            jobFactoryMock.list.resolves([publishJob, mainJob]);

            return pipeline
                .remove()
                .then(() => {
                    assert.fail('should not get here');
                })
                .catch(err => {
                    assert.isOk(err);
                    assert.equal(err.message, 'error removing job');
                });
        });

        it('remove events recursively', () => {
            const pipelineTypeMatcher = sinon.match(function (value) {
                return value && value.params && value.params.type === 'pipeline';
            });
            const prTypeMatcher = sinon.match(function (value) {
                return value && value.params && value.params.type === 'pr';
            });
            let i;

            for (i = 0; i < 4; i += 1) {
                eventFactoryMock.list.withArgs(pipelineTypeMatcher).onCall(i).resolves([testEvent]);
            }
            eventFactoryMock.list.withArgs(pipelineTypeMatcher).onCall(i).resolves([]);

            for (i = 0; i < 2; i += 1) {
                eventFactoryMock.list.withArgs(prTypeMatcher).onCall(i).resolves([testEvent]);
            }
            eventFactoryMock.list.withArgs(prTypeMatcher).onCall(i).resolves([]);

            return pipeline.remove().then(() => {
                assert.callCount(eventFactoryMock.list, 8);

                // Delete all the events
                assert.callCount(testEvent.remove, 6);

                // Delete the pipeline
                assert.calledOnce(datastore.remove);
            });
        });

        it('remove child pipelines', () => {
            pipelineFactoryMock.list.resolves([childPipelineMock, childPipelineMock]);

            return pipeline.remove().then(() => {
                // Delete all the child pipelines
                assert.callCount(childPipelineMock.remove, 2);

                // Delete the pipeline
                assert.calledOnce(datastore.remove);
            });
        });

        it('fail if getEvents returns error', () => {
            eventFactoryMock.list.rejects(new Error('error'));

            return pipeline
                .remove()
                .then(() => {
                    assert.fail('should not get here');
                })
                .catch(err => {
                    assert.isOk(err);
                    assert.equal(err.message, 'error');
                });
        });

        it('fail if event.remove returns error', () => {
            testEvent.remove.rejects(new Error('error removing event'));
            eventFactoryMock.list.resolves([testEvent]);

            return pipeline
                .remove()
                .then(() => {
                    assert.fail('should not get here');
                })
                .catch(err => {
                    assert.isOk(err);
                    assert.equal(err.message, 'error removing event');
                });
        });

        it('fail if secret.remove returns error', () => {
            secret.remove.rejects(new Error('error removing secret'));

            return pipeline
                .remove()
                .then(() => {
                    assert.fail('should not get here');
                })
                .catch(err => {
                    assert.isOk(err);
                    assert.equal(err.message, 'error removing secret');
                });
        });

        it('fail if token.remove returns error', () => {
            secret.remove.reset();
            token.remove.rejects(new Error('error removing token'));

            return pipeline
                .remove()
                .then(() => {
                    assert.fail('should not get here');
                })
                .catch(err => {
                    assert.isOk(err);
                    assert.equal(err.message, 'error removing token');
                });
        });

        it("does not remove parent pipeline's secrets", () => {
            const childPipeline = new PipelineModel(pipelineConfig);

            childPipeline.id = 2;
            childPipeline.configPipelineId = testId;

            const childSecret = {
                name: 'TEST_CHILD',
                value: 'testvalue',
                allowInPR: true,
                pipelineId: childPipeline.id,
                remove: sinon.stub().resolves(null)
            };

            secretFactoryMock.list.onCall(0).resolves([childSecret]);
            secretFactoryMock.list.onCall(1).resolves([secret]);

            childPipeline.remove().then(() => {
                assert.notCalled(secret.remove);
                assert.calledOnce(childSecret.remove);
            });
        });
    });

    describe('get tokens', () => {
        it('has a tokens getter', () => {
            const listConfig = {
                params: {
                    pipelineId: testId
                }
            };

            tokenFactoryMock.list.resolves(null);
            // when we fetch tokens it resolves to a promise
            assert.isFunction(pipeline.tokens.then);
            // and a factory is called to create that promise
            assert.calledWith(tokenFactoryMock.list, listConfig);

            // When we call user.tokens again it is still a promise
            assert.isFunction(pipeline.tokens.then);
            // ...but the factory was not recreated, since the promise is stored
            // as the model's tokens property, now
            assert.calledOnce(tokenFactoryMock.list);
        });
    });

    describe('get metrics', () => {
        const startTime = '2019-01-20T12:00:00.000Z';
        const endTime = '2019-01-30T12:00:00.000Z';
        const page = 1;
        const count = 2;
        const build11 = {
            id: 11,
            jobId: 1,
            eventId: 1,
            startTime: '2019-01-22T21:08:00.000Z', // minStartTime for event1
            endTime: '2019-01-22T21:30:00.000Z',
            status: 'SUCCESS',
            imagePullTime: 20,
            queuedTime: 1
        };
        const build12 = {
            id: 12,
            jobId: 2,
            eventId: 1,
            startTime: '2019-01-22T21:21:00.000Z',
            endTime: '2019-01-22T22:30:00.000Z', // maxEndTime for event1
            status: 'FAILURE',
            imagePullTime: 30,
            queuedTime: 2
        };
        const build13 = {
            id: 13,
            jobId: 3,
            eventId: 1,
            startTime: '2019-01-22T21:21:00.000Z',
            endTime: '2019-01-22T22:30:00.000Z', // maxEndTime for event1
            status: 'FAILURE',
            imagePullTime: 30,
            queuedTime: 2
        };
        let build21;
        const build22 = {
            id: 22,
            jobId: 1,
            eventId: 2,
            startTime: '2019-01-24T11:30:00.000Z', // minStartTime for event2
            endTime: '2019-01-24T15:30:00.000Z', // maxEndTime for event2
            status: 'SUCCESS',
            imagePullTime: 50,
            queuedTime: 4
        };
        const duration1 = dayjs(build12.endTime).diff(dayjs(build11.startTime), 'second');
        const duration2 = dayjs(build22.endTime).diff(dayjs(build22.startTime), 'second');
        let event0;
        let event1;
        let event2;
        let metrics;

        beforeEach(() => {
            build21 = {
                id: 21,
                jobId: 2,
                eventId: 2,
                startTime: '2019-01-24T11:31:00.000Z',
                endTime: '2019-01-24T12:20:00.000Z',
                status: 'SUCCESS',
                imagePullTime: 40,
                queuedTime: 3
            };
            event1 = {
                id: 1233,
                causeMessage: 'Merged by batman',
                commit: {
                    author: {
                        name: 'BatMan',
                        username: 'batman'
                    },
                    message: 'Update screwdriver.yaml',
                    // eslint-disable-next-line max-len
                    url: 'https://github.com/Code-Beast/models/commit/14b920bef306eb1bde8ec0b6a32372eebecc6d0e'
                },
                createTime: '2019-01-22T21:00:00.000Z',
                creator: {
                    name: 'BatMan',
                    username: 'batman'
                },
                meta: {
                    meta: { summary: { foo: 'bar' } }
                },
                pipelineId: 300123,
                sha: '14b920bef306eb1bde8ec0b6a32372eebecc6d0e',
                configPipelineSha: '14b920bef306eb1bde8ec0b6a32372eebecc6d0e',
                startFrom: '~commit',
                type: 'pipeline',
                workflowGraph: {
                    nodes: [{ name: '~pr' }, { name: '~commit' }, { name: 'test', id: 124 }],
                    edges: [
                        { src: '~pr', dest: 'test' },
                        { src: '~commit', dest: 'test' }
                    ]
                },
                pr: {},
                duration: 25,
                getMetrics: sinon.stub().resolves([build11, build12])
            };
            event2 = {
                id: 1234,
                commit: {
                    author: {
                        name: 'BatMan',
                        username: 'batman'
                    },
                    message: 'Update package.json',
                    // eslint-disable-next-line max-len
                    url: 'https://github.com/Code-Beast/models/commit/14b920bef306eb1bde8ec0b6a32372eebecc6d0e'
                },
                createTime: '2019-01-24T11:25:00.610Z',
                sha: '14b920bef306eb1bde8ec0b6a32372eebecc6d0e',
                getMetrics: sinon.stub().resolves([build21, build22])
            };
            event0 = {
                id: 1235,
                createTime: '2019-01-24T11:25:00.610Z',
                sha: '14b920bef306eb1bde8ec0b6a32372eebecc6d0e',
                getMetrics: sinon.stub().resolves([])
            };
            metrics = [
                {
                    id: event1.id,
                    createTime: event1.createTime,
                    sha: event1.sha,
                    commit: event1.commit,
                    causeMessage: event1.causeMessage,
                    duration: duration1,
                    status: build12.status,
                    imagePullTime: build11.imagePullTime + build12.imagePullTime,
                    queuedTime: build11.queuedTime + build12.queuedTime,
                    builds: [build11, build12],
                    downtimeDuration: dayjs(new Date()).diff(dayjs(new Date(build12.endTime)), 'second'),
                    isDowntimeEvent: true,
                    maxEndTime: new Date(build12.endTime)
                },
                {
                    id: event2.id,
                    createTime: event2.createTime,
                    sha: event2.sha,
                    commit: event2.commit,
                    causeMessage: event2.causeMessage,
                    duration: duration2,
                    status: build22.status,
                    imagePullTime: build21.imagePullTime + build22.imagePullTime,
                    queuedTime: build21.queuedTime + build22.queuedTime,
                    builds: [build21, build22],
                    isDowntimeEvent: false,
                    maxEndTime: new Date(build22.endTime)
                }
            ];
        });

        it('generates metrics by time', () => {
            const eventListConfig = {
                params: {
                    pipelineId: testId,
                    type: 'pipeline'
                },
                sort: 'ascending',
                sortBy: 'id',
                paginate: {
                    page: DEFAULT_PAGE,
                    count: MAX_METRIC_GET_COUNT
                },
                startTime,
                endTime,
                readOnly: true
            };

            eventFactoryMock.list.resolves([event1, event0, event2]);

            return pipeline.getMetrics({ startTime, endTime }).then(result => {
                assert.calledWith(eventFactoryMock.list, eventListConfig);
                assert.calledOnce(event1.getMetrics);
                assert.calledOnce(event2.getMetrics);
                assert.deepEqual(result, metrics);
            });
        });

        it('generates metrics for specified downtime jobs', () => {
            const eventListConfig = {
                params: {
                    pipelineId: testId,
                    type: 'pipeline'
                },
                sort: 'ascending',
                sortBy: 'id',
                paginate: {
                    page: DEFAULT_PAGE,
                    count: MAX_METRIC_GET_COUNT
                },
                startTime,
                endTime,
                readOnly: true
            };

            event1.getMetrics = sinon.stub().resolves([build11, build12, build13]);
            build21.status = 'FAILURE';

            metrics = [
                {
                    id: event1.id,
                    createTime: event1.createTime,
                    sha: event1.sha,
                    commit: event1.commit,
                    causeMessage: event1.causeMessage,
                    duration: duration1,
                    status: build13.status,
                    imagePullTime: build11.imagePullTime + build12.imagePullTime + build13.imagePullTime,
                    queuedTime: build11.queuedTime + build12.queuedTime + build13.queuedTime,
                    builds: [build11, build12, build13],
                    downtimeDuration: dayjs(new Date(build22.endTime)).diff(dayjs(new Date(build13.endTime)), 'second'),
                    isDowntimeEvent: true,
                    maxEndTime: new Date(build13.endTime)
                },
                {
                    id: event2.id,
                    createTime: event2.createTime,
                    sha: event2.sha,
                    commit: event2.commit,
                    causeMessage: event2.causeMessage,
                    duration: duration2,
                    status: build22.status,
                    imagePullTime: build21.imagePullTime + build22.imagePullTime,
                    queuedTime: build21.queuedTime + build22.queuedTime,
                    builds: [build21, build22],
                    downtimeDuration: dayjs(new Date()).diff(dayjs(new Date(build22.endTime)), 'second'),
                    isDowntimeEvent: true,
                    maxEndTime: new Date(build22.endTime)
                }
            ];

            eventFactoryMock.list.resolves([event1, event0, event2]);

            return pipeline.getMetrics({ startTime, endTime, downtimeJobs: [2, 3] }).then(result => {
                assert.calledWith(eventFactoryMock.list, eventListConfig);
                assert.calledOnce(event1.getMetrics);
                assert.calledOnce(event2.getMetrics);
                assert.deepEqual(result, metrics);
            });
        });

        it('generates metrics by pagination', () => {
            const eventListConfig = {
                params: {
                    pipelineId: testId,
                    type: 'pipeline'
                },
                sort: 'ascending',
                sortBy: 'id',
                paginate: {
                    page,
                    count
                },
                readOnly: true
            };

            eventFactoryMock.list.resolves([event1, event0, event2]);

            return pipeline.getMetrics({ page, count }).then(result => {
                assert.calledWith(eventFactoryMock.list, eventListConfig);
                assert.calledOnce(event0.getMetrics);
                assert.calledOnce(event2.getMetrics);
                assert.calledOnce(event1.getMetrics);
                assert.deepEqual(result, metrics);
            });
        });

        it('generates metrics by pagination if page is available but count', () => {
            const eventListConfig = {
                params: {
                    pipelineId: testId,
                    type: 'pipeline'
                },
                sort: 'ascending',
                sortBy: 'id',
                paginate: {
                    page,
                    count: undefined
                },
                readOnly: true
            };

            eventFactoryMock.list.resolves([event1, event0, event2]);

            return pipeline.getMetrics({ page }).then(result => {
                assert.calledWith(eventFactoryMock.list, eventListConfig);
                assert.calledOnce(event0.getMetrics);
                assert.calledOnce(event2.getMetrics);
                assert.calledOnce(event1.getMetrics);
                assert.deepEqual(result, metrics);
            });
        });

        it('generates metrics by pagination if count is available but page', () => {
            const eventListConfig = {
                params: {
                    pipelineId: testId,
                    type: 'pipeline'
                },
                sort: 'ascending',
                sortBy: 'id',
                paginate: {
                    page: undefined,
                    count
                },
                readOnly: true
            };

            eventFactoryMock.list.resolves([event1, event0, event2]);

            return pipeline.getMetrics({ count }).then(result => {
                assert.calledWith(eventFactoryMock.list, eventListConfig);
                assert.calledOnce(event0.getMetrics);
                assert.calledOnce(event2.getMetrics);
                assert.calledOnce(event1.getMetrics);
                assert.deepEqual(result, metrics);
            });
        });

        describe('aggregate metrics', () => {
            const RewirePipelineModel = rewire('../../lib/pipeline');

            // eslint-disable-next-line no-underscore-dangle
            RewirePipelineModel.__set__('MAX_METRIC_GET_COUNT', FAKE_MAX_METRIC_GET_COUNT);
            let eventListConfig;

            beforeEach(() => {
                pipeline = new RewirePipelineModel(pipelineConfig);
                eventListConfig = {
                    params: {
                        pipelineId: testId,
                        type: 'pipeline'
                    },
                    startTime,
                    endTime,
                    sort: 'ascending',
                    sortBy: 'id',
                    paginate: {
                        page: DEFAULT_PAGE,
                        count: FAKE_MAX_METRIC_GET_COUNT
                    },
                    readOnly: true
                };
                const testEvents = [];
                let currentDay = event1.createTime;

                // generate 8 mock builds
                for (let i = 0; i < 8; i += 1) {
                    testEvents.push({ ...event1 });
                    testEvents[i].id = i;

                    if (i % 3 === 0) {
                        currentDay = dayjs(currentDay).add(2, 'day');
                    }

                    const testBuild = {
                        id: 8888,
                        eventId: i,
                        status: 'SUCCESS',
                        imagePullTime: 10 + i,
                        queuedTime: 5 + i,
                        createTime: currentDay.toISOString(),
                        startTime: dayjs(currentDay).add(10, 'minute').toISOString(),
                        endTime: dayjs(currentDay)
                            .add(20 + i, 'minute')
                            .toISOString()
                    };

                    testEvents[i].getMetrics = sinon.stub().resolves([testBuild]);
                    testEvents[i].createTime = currentDay.toISOString();
                }

                eventFactoryMock.list.onCall(0).resolves(testEvents.slice(0, 5));
                eventFactoryMock.list.onCall(1).resolves(testEvents.slice(5, testEvents.length));
            });

            it('generates daily aggregated metrics', () => {
                metrics = [
                    {
                        createTime: '2019-01-24T21:00:00.000Z',
                        duration: 660,
                        queuedTime: 6,
                        imagePullTime: 11
                    },
                    {
                        createTime: '2019-01-26T21:00:00.000Z',
                        duration: 840,
                        queuedTime: 9,
                        imagePullTime: 14
                    },
                    {
                        createTime: '2019-01-28T21:00:00.000Z',
                        duration: 990,
                        queuedTime: 11.5,
                        imagePullTime: 16.5
                    }
                ];

                return pipeline.getMetrics({ startTime, endTime, aggregateInterval: 'day' }).then(result => {
                    assert.calledTwice(eventFactoryMock.list);
                    assert.calledWith(eventFactoryMock.list.firstCall, eventListConfig);

                    eventListConfig.paginate.page = 2;
                    assert.calledWith(eventFactoryMock.list.secondCall, eventListConfig);

                    assert.deepEqual(result, metrics);
                });
            });

            it('generates monthly aggregated metrics', () => {
                metrics = [
                    {
                        createTime: '2019-01-24T21:00:00.000Z',
                        duration: 810, // AVG(SUM(10:17)) * 60 seconds
                        imagePullTime: 13.5, // AVG(SUM(10:17))
                        queuedTime: 8.5 // AVG(SUM(5:12))
                    }
                ];

                return pipeline.getMetrics({ startTime, endTime, aggregateInterval: 'month' }).then(result => {
                    assert.calledTwice(eventFactoryMock.list);
                    assert.calledWith(eventFactoryMock.list.firstCall, eventListConfig);

                    eventListConfig.paginate.page = 2;
                    assert.calledWith(eventFactoryMock.list.secondCall, eventListConfig);

                    assert.deepEqual(result, metrics);
                });
            });

            it('accounts for empty metrics', () => {
                // this build missing some stats
                const badbuild = {
                    id: 22,
                    eventId: 2,
                    status: 'SUCCESS',
                    queuedTime: 4,
                    duration: 30
                };
                const testBuild = { ...build21 };

                delete testBuild.startTime;

                event2.getMetrics = sinon.stub().resolves([testBuild, badbuild]);

                eventFactoryMock.list.onCall(0).resolves([event0, event1, event2]);
                metrics = [
                    {
                        createTime: '2019-01-24T11:25:00.610Z',
                        duration: 4920,
                        imagePullTime: 45,
                        queuedTime: 5
                    }
                ];

                return pipeline.getMetrics({ startTime, endTime, aggregateInterval: 'month' }).then(result => {
                    assert.calledOnce(eventFactoryMock.list);
                    assert.calledWith(eventFactoryMock.list.firstCall, eventListConfig);

                    assert.deepEqual(result, metrics);
                });
            });
        });

        it('does not fail if stats is missing', () => {
            const build14 = {
                id: 13,
                eventId: 1,
                startTime: '2019-01-22T21:10:00.000Z',
                endTime: '2019-01-22T21:12:00.000Z',
                status: 'SUCCESS'
            };

            event1.getMetrics = sinon.stub().resolves([build11, build12, build14]);
            metrics[0].builds = [build11, build12, build14];

            eventFactoryMock.list.resolves([event1, event2]);

            return pipeline.getMetrics({ startTime, endTime }).then(result => {
                assert.calledOnce(event1.getMetrics);
                assert.calledOnce(event2.getMetrics);
                assert.deepEqual(result, metrics);
            });
        });

        it('do not fail if queuedTime and imagePullTime are not there', () => {
            const build14 = {
                id: 13,
                eventId: 1,
                startTime: '2019-01-22T21:10:00.000Z',
                endTime: '2019-01-22T21:12:00.000Z',
                status: 'SUCCESS'
            };

            event1.getMetrics = sinon.stub().resolves([build14, build12, build11]);
            metrics[0].builds = [build14, build12, build11];
            eventFactoryMock.list.resolves([event1, event2]);

            return pipeline.getMetrics({ startTime, endTime }).then(result => {
                assert.calledOnce(event1.getMetrics);
                assert.calledOnce(event2.getMetrics);
                assert.deepEqual(result, metrics);
            });
        });

        it('does not fail if empty builds', () => {
            eventFactoryMock.list.resolves([event1, event2]);
            event1.getMetrics = sinon.stub().resolves([]);
            metrics = metrics.slice(1);

            return pipeline.getMetrics({ startTime, endTime }).then(result => {
                assert.deepEqual(result, metrics);
            });
        });

        it('works with no startTime or endTime params passed in', () => {
            const eventListConfig = {
                params: {
                    pipelineId: testId,
                    type: 'pipeline'
                },
                sort: 'ascending',
                sortBy: 'id',
                paginate: {
                    page: DEFAULT_PAGE,
                    count: MAX_METRIC_GET_COUNT
                },
                readOnly: true
            };

            eventFactoryMock.list.resolves([event1, event2]);

            return pipeline.getMetrics().then(result => {
                assert.calledWith(eventFactoryMock.list, eventListConfig);
                assert.deepEqual(result, metrics);
            });
        });

        it('rejects with errors', () => {
            eventFactoryMock.list.rejects(new Error('cannotgetit'));

            return pipeline
                .getMetrics({ startTime, endTime })
                .then(() => {
                    assert.fail('Should not get here');
                })
                .catch(err => {
                    assert.instanceOf(err, Error);
                    assert.equal(err.message, 'cannotgetit');
                });
        });
    });
});
