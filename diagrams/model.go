package design

import . "goa.design/model/dsl"

var _ = Design("Goa Documentation Diagrams", "Architecture diagrams for goa.design documentation", func() {
	Version("1.0.0")

	// =========================================================================
	// Goa Workflow Diagram - Three-phase design workflow
	// =========================================================================

	var GoaWorkflowSystem = SoftwareSystem("Goa Framework", "Design-first API development", func() {
		Container("Design", "design/*.go - Define your API using Goa DSL", "Go DSL", func() {
			Tag("goa", "folder")
			Uses("Generate", "feeds into")
		})

		Container("Generate", "goa gen - Produces server scaffolding, clients, OpenAPI specs", "CLI", func() {
			Tag("goa")
			Uses("Implement", "used by")
		})

		Container("Implement", "service.go - Write your business logic", "Go", func() {
			Tag("goa")
		})
	})

	// =========================================================================
	// Goa-AI Run Tree Diagram - Hierarchical agent execution
	// =========================================================================

	var GoaAISystem = SoftwareSystem("Goa-AI Runtime", "Agentic system runtime", func() {
		Container("Parent Run", "research-assistant", "Agent Run", func() {
			Tag("goa")
			Uses("search_web", "invokes")
			Uses("Child Run", "delegates to", func() { Tag("async") })
			Uses("compile_report", "invokes")
		})

		Container("search_web", "Tool call returning results", "Tool", func() {
			Tag("goa")
		})

		Container("Child Run", "summarizer-agent", "Agent Run", func() {
			Tag("goa")
			Uses("extract_key_points", "invokes")
			Uses("format_markdown", "invokes")
		})

		Container("compile_report", "Terminal tool call returning the final report", "Tool", func() {
			Tag("goa")
		})

		Container("extract_key_points", "Returns summary", "Tool", func() {
			Tag("goa")
		})

		Container("format_markdown", "Returns output", "Tool", func() {
			Tag("goa")
		})
	})

	// =========================================================================
	// Goa-AI Registry Cluster Diagram - Multi-node clustering with shared state
	// =========================================================================

	var RegistryClusterSystem = SoftwareSystem("Registry Cluster", "Multi-node registry cluster", func() {
		Container("Registry 1", "gRPC server handling discovery and invocation", "Registry", func() {
			Tag("goa")
			Uses("Shared State", "Pulse streams, catalog state")
		})

		Container("Registry 2", "gRPC server handling discovery and invocation", "Registry", func() {
			Tag("goa")
			Uses("Shared State", "Pulse streams, catalog state")
		})

		Container("Registry N", "gRPC server handling discovery and invocation", "Registry", func() {
			Tag("goa")
			Uses("Shared State", "Pulse streams, catalog state")
		})

		Container("Shared State", "Toolset registrations, health, streams", "Redis", func() {
			Tag("store")
		})
	})

	// =========================================================================
	// Goa-AI Registry Topology Diagram - Agent-registry-provider flow
	// =========================================================================

	var RegistryTopologySystem = SoftwareSystem("Registry Topology", "Agent-registry-provider topology", func() {
		Container("Agent 1", "AI agent consuming tools", "Agent", func() {
			Tag("goa")
			Uses("Registry", "gRPC")
		})

		Container("Agent 2", "AI agent consuming tools", "Agent", func() {
			Tag("goa")
			Uses("Registry", "gRPC")
		})

		Container("Agent N", "AI agent consuming tools", "Agent", func() {
			Tag("goa")
			Uses("Registry", "gRPC")
		})

		Container("Registry", "Clustered gateway for toolset discovery", "Registry", func() {
			Tag("goa")
			Uses("Provider 1", "Streaming", func() { Tag("async") })
			Uses("Provider 2", "Streaming", func() { Tag("async") })
			Uses("Provider N", "Streaming", func() { Tag("async") })
		})

		Container("Provider 1", "Toolset provider service", "Provider", func() {
			Tag("goa")
		})

		Container("Provider 2", "Toolset provider service", "Provider", func() {
			Tag("goa")
		})

		Container("Provider N", "Toolset provider service", "Provider", func() {
			Tag("goa")
		})
	})

	// =========================================================================
	// Goa-AI Registry Architecture Diagram - Internal components
	// =========================================================================

	var RegistryArchSystem = SoftwareSystem("Registry Architecture", "Internal registry components", func() {
		Container("Registry", "Handles discovery and invocation requests", "gRPC Service", func() {
			Tag("goa")
			Uses("Store", "reads/writes toolset metadata")
			Uses("Health Tracker", "checks provider health")
			Uses("Stream Manager", "routes tool calls")
		})

		Container("Store", "Toolset metadata persistence", "Memory/MongoDB", func() {
			Tag("store")
		})

		Container("Health Tracker", "Monitors provider liveness via ping/pong", "Component", func() {
			Tag("goa")
		})

		Container("Stream Manager", "Manages Pulse streams for tool routing", "Component", func() {
			Tag("goa")
		})
	})

	// =========================================================================
	// Pulse Streaming Diagram - Event producer/consumer architecture
	// =========================================================================

	var PulseStreamingSystem = SoftwareSystem("Pulse Streaming", "Event streaming architecture", func() {
		Container("Event Producer", "Publishes events to streams", "Producer", func() {
			Tag("goa")
			Uses("Stream A", "Add")
			Uses("Stream B", "Add")
		})

		Container("Stream A", "Redis Stream with Topic", "Stream", func() {
			Tag("queue")
			Uses("Event Consumer", "Event", func() { Tag("async") })
		})

		Container("Stream B", "Redis Stream with Topic", "Stream", func() {
			Tag("queue")
			Uses("Event Consumer", "Event", func() { Tag("async") })
		})

		Container("Event Consumer", "Consumes events from streams", "Consumer", func() {
			Tag("goa")
		})
	})

	// =========================================================================
	// Pulse Worker Pool Diagram - Job dispatch architecture
	// =========================================================================

	var PulsePoolSystem = SoftwareSystem("Pulse Worker Pool", "Worker pool architecture", func() {
		Container("Job Producer", "Dispatches jobs with keys", "Producer", func() {
			Tag("goa")
			Uses("Pool Node", "Job+Key")
		})

		Container("Pool Node", "Contains Sink for job routing", "Node", func() {
			Tag("goa")
			Uses("Worker Node", "Job", func() { Tag("async") })
		})

		Container("Worker Node", "Contains Reader and Worker", "Node", func() {
			Tag("goa")
		})
	})

	// =========================================================================
	// Pulse Replicated Map Diagram - Distributed state synchronization
	// =========================================================================

	var PulseRmapSystem = SoftwareSystem("Pulse Replicated Map", "Replicated map architecture", func() {
		Container("Node A", "Application node", "Node", func() {
			Tag("goa")
			Uses("Replicated Map", "Set")
		})

		Container("Replicated Map", "Eventually-consistent key-value store", "Redis", func() {
			Tag("store")
			Uses("Node B", "Update", func() { Tag("async") })
		})

		Container("Node B", "Application node", "Node", func() {
			Tag("goa")
		})
	})

	// =========================================================================
	// Chorus Architecture Diagram - Multi-agent coordination over MCP and Pulse
	// =========================================================================

	var _ = SoftwareSystem("Coding Agents", "Coding sessions that share channels and send direct messages", func() {
		External()
		Tag("Application")
		Uses("Chorus/Chorus Server", "Calls who, join, leave, send, and read")
		Uses("Chorus/Chorus CLI", "Starts watches and receives wake signals")
	})

	var _ = SoftwareSystem("Browser & Local Tools", "People and local apps following work in the swarm", func() {
		External()
		Tag("Application")
		Uses("Chorus/Chorus Server", "Reads activity, posts messages, and marks displayed messages seen")
	})

	var _ = SoftwareSystem("Herdr Core", "Runs local agent terminals and streams pane output", func() {
		External()
		Tag("Application")
	})

	var ChorusArchSystem = SoftwareSystem("Chorus", "Multi-agent coordination over MCP and Pulse", func() {
		Container("Chorus CLI", "Waits for unread messages in the background and prints wake signals", "Go", func() {
			Tag("Application")
			Uses("Chorus/Chorus Server", "Waits for unread signals and confirms printed notifications")
		})

		Container("Chorus Server", "Serves MCP tools, watch requests, and the dashboard", "Goa-AI & Pulse", func() {
			Tag("Application")
			Uses("Herdr Core", "Labels terminals, verifies running programs, and streams terminal output", func() { Tag("async") })
			Uses("Swarm Control Plane", "Shares presence, subscriptions, pins, watch leases, and read positions", func() { Tag("async") })
			Uses("Message Streams", "Stores posts and reads unread messages")
			Uses("Publication Lock", "Orders posts, watch confirmations, and dashboard acknowledgements")
		})

		Container("Swarm Control Plane", "Replicates swarm state, watch leases, and agent and dashboard seen state", "Redis & Pulse rmap", func() {
			Tag("Storage")
		})

		Container("Message Streams", "Retains recent channel and direct messages", "Redis Streams & Pulse streaming", func() {
			Tag("Stream")
		})

		Container("Publication Lock", "One lease per channel or direct-message inbox", "Redis & Pulse semaphore", func() {
			Tag("Storage")
		})
	})

	// =========================================================================
	// Highbay Architecture Diagram - Contract-driven multi-agent control plane
	// =========================================================================

	var HighbayArchSystem = SoftwareSystem("Highbay", "Agentic control plane for Goa and Goa-AI services", func() {
		Container("Architect", "Drafts outcomes, Story flows, C4 model, contracts, and design doc", "MCP Client", func() {
			Tag("highbay")
			Uses("Highbay Server", "init_project, update_draft, refresh_story, propose_change", func() { Tag("highbay-sync") })
		})

		Container("Skeptic", "Reviews proposals independently without editing the design", "MCP Client", func() {
			Tag("highbay")
			Uses("Highbay Server", "get_studio_snapshot, submit_design_review", func() { Tag("highbay-sync") })
		})

		Container("Browser Workspace", "Person writes requests, settles Decisions, walks flows, and merges", "/views UI", func() {
			Tag("highbay")
			Uses("Highbay Server", "request, answer, agree, approve, merge", func() { Tag("highbay-sync") })
		})

		Container("Highbay Server", "Role-scoped control plane, code generator, and build coordinator", "Goa-AI MCP & HTTP", func() {
			Tag("highbay")
			Uses("Tester", "Flow test assignment & suite check (.highbay-tests)", func() { Tag("highbay-async") })
			Uses("Builders", "Agreed base commit, generate_code & Docker check (.highbay-build)", func() { Tag("highbay-async") })
			Uses("Verifier", "Runs accepted eval/ suite against candidate binaries", func() { Tag("highbay-sync") })
		})

		Container("Tester", "Authors scenario checks in eval/ without touching service code", "MCP Client", func() {
			Tag("highbay")
		})

		Container("Builders", "Implement service handlers against locked Goa contracts", "MCP Clients", func() {
			Tag("highbay")
		})

		Container("Verifier", "Compiles digest-pinned binaries and executes Goa-AI eval suite", "Process Group", func() {
			Tag("highbay-verifier")
		})
	})

	// =========================================================================
	// Views
	// =========================================================================

	Views(func() {
		ContainerView(GoaWorkflowSystem, "GoaWorkflow", "Goa three-phase workflow: Design → Generate → Implement", func() {
			Add("Design")
			Add("Generate")
			Add("Implement")
			AutoLayout(RankLeftRight)
		})

		ContainerView(GoaAISystem, "RunTree", "Hierarchical agent execution with run trees", func() {
			Add("Parent Run")
			Add("search_web")
			Add("Child Run")
			Add("compile_report")
			Add("extract_key_points")
			Add("format_markdown")
			AutoLayout(RankLeftRight)
		})

		ContainerView(RegistryClusterSystem, "RegistryCluster", "Multi-node registry cluster with shared Redis state", func() {
			Add("Registry 1")
			Add("Registry 2")
			Add("Registry N")
			Add("Shared State")
			AutoLayout(RankLeftRight)
		})

		ContainerView(RegistryTopologySystem, "RegistryTopology", "Agent-registry-provider topology", func() {
			Add("Agent 1")
			Add("Agent 2")
			Add("Agent N")
			Add("Registry")
			Add("Provider 1")
			Add("Provider 2")
			Add("Provider N")
			AutoLayout(RankLeftRight)
		})

		ContainerView(RegistryArchSystem, "RegistryArchitecture", "Internal registry components", func() {
			Add("Registry")
			Add("Store")
			Add("Health Tracker")
			Add("Stream Manager")
			AutoLayout(RankLeftRight)
		})

		ContainerView(PulseStreamingSystem, "PulseStreaming", "Event streaming architecture", func() {
			Add("Event Producer")
			Add("Stream A")
			Add("Stream B")
			Add("Event Consumer")
			AutoLayout(RankLeftRight)
		})

		ContainerView(PulsePoolSystem, "PulsePool", "Worker pool job dispatch", func() {
			Add("Job Producer")
			Add("Pool Node")
			Add("Worker Node")
			AutoLayout(RankLeftRight)
		})

		ContainerView(PulseRmapSystem, "PulseRmap", "Replicated map synchronization", func() {
			Add("Node A")
			Add("Replicated Map")
			Add("Node B")
			AutoLayout(RankLeftRight)
		})

		ContainerView(ChorusArchSystem, "ChorusArchitecture", "How agents and people use Chorus and how it stores messages and read positions", func() {
			Add("Coding Agents")
			Add("Browser & Local Tools")
			Add("Herdr Core")
			Add("Chorus CLI")
			Add("Chorus Server")
			Add("Swarm Control Plane")
			Add("Message Streams")
			Add("Publication Lock")
			SystemBoundariesVisible()
			AutoLayout(RankLeftRight)
		})

		ContainerView(HighbayArchSystem, "HighbayArchitecture", "Highbay contract-driven control plane and independent verification", func() {
			Add("Architect")
			Add("Skeptic")
			Add("Browser Workspace")
			Add("Highbay Server")
			Add("Tester")
			Add("Builders")
			Add("Verifier")
			AutoLayout(RankLeftRight)
		})

		ApplyGoaStyles()
		Styles(func() {
			// Give the diagram readable colors when it is opened as its own SVG.
			ElementStyle("Application", func() {
				Background("#24509a")
				Color("#ffffff")
			})
			ElementStyle("Storage", func() {
				Background("#58418a")
				Color("#ffffff")
				Shape(ShapeCylinder)
			})
			ElementStyle("Stream", func() {
				Background("#126366")
				Color("#ffffff")
				Shape(ShapePipe)
			})
		})
	})
})
