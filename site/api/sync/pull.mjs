import { bindRoute } from '../../server.mjs'

const route = bindRoute('/api/sync/pull')

export default route
export { route as GET }
